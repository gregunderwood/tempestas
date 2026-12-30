import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import {
  ApiErrorCode,
  isRuleTemplateId,
  ZONE_SLUG_PATTERN,
  type AppliedRuleTemplate,
  type NewZoneDefaults,
  type RuleTemplate,
  type Zone,
  type ZoneRuleChange,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { assertIsLeader } from '../common/assert-is-leader';
import { Clock } from '../common/clock';
import { RulesTurn } from '../common/rules-turn';
import { HardwareService } from '../hardware/hardware.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { resolveDefaultTimezone } from '../readings/zone-daylight';
import {
  findRuleTemplate,
  parseTemplateRulesConfig,
  RULE_TEMPLATES,
} from '../rules/rule-templates';
import {
  parseZoneRulesConfig,
  type ParsedRulesConfig,
} from '../rules/rules-config';
import { DroppedDevices } from './dropped-devices';
import type { CreateZoneDto } from './dto/create-zone.dto';
import { resolveIanaTimezone } from './iana-timezone';
import { ZoneEntity } from './models';
import { buildRulesOffConfig } from './new-zone-config';
import {
  ZoneRuleChangeStore,
  type ReplacedRulesConfig,
} from './zone-rule-change-store';

const UNIQUE_VIOLATION = '23505';

type NewZoneFields = Pick<ZoneEntity, 'slug' | 'displayName' | 'rulesConfig'>;

@Injectable()
export class ZonesService {
  constructor(
    @InjectRepository(ZoneEntity)
    private readonly zones: Repository<ZoneEntity>,
    private readonly hardware: HardwareService,
    private readonly realtime: RealtimeGateway,
    private readonly config: ConfigService,
    private readonly ruleChanges: ZoneRuleChangeStore,
    private readonly clock: Clock,
    private readonly rulesTurn: RulesTurn,
    private readonly droppedDevices: DroppedDevices,
  ) {}

  async findAll(): Promise<Zone[]> {
    const rows = await this.zones.find({ order: { slug: 'ASC' } });
    return rows.map(toZone);
  }

  findNewZoneDefaults(): NewZoneDefaults {
    return { timezone: resolveDefaultTimezone(this.config) };
  }

  async create(request: CreateZoneDto): Promise<Zone> {
    assertIsLeader(this.hardware.isLeader, 'creates zones');
    assertIsKebabCase(request.slug);
    const rulesConfig = buildCheckedRulesConfig(
      requireIanaTimezone(request.timezone),
    );
    await this.assertSlugIsFree(request.slug);

    const saved = await this.insertZone({
      slug: request.slug,
      displayName: request.displayName.trim(),
      rulesConfig,
    });
    const zone = toZone(saved);
    this.realtime.publishZoneState(zone);
    return zone;
  }

  listRuleTemplates(): RuleTemplate[] {
    return structuredClone([...RULE_TEMPLATES]);
  }

  async applyRuleTemplate(
    zoneId: string,
    templateId: string,
    changedFrom: string,
  ): Promise<AppliedRuleTemplate> {
    assertIsLeader(this.hardware.isLeader, 'applies rule templates');
    const template = requireRuleTemplate(templateId);
    return this.rulesTurn.run(() =>
      this.applyInTurn(zoneId, template, changedFrom),
    );
  }

  async findRuleChanges(zoneId: string): Promise<ZoneRuleChange[]> {
    if (!(await this.zones.existsBy({ id: zoneId }))) {
      throw buildZoneNotFoundError(zoneId);
    }
    return this.ruleChanges.findChanges(zoneId);
  }

  // Saved last: a stop or failure before then leaves the old rules driving everything. No cycle can run meanwhile.
  private async applyInTurn(
    zoneId: string,
    template: RuleTemplate,
    changedFrom: string,
  ): Promise<AppliedRuleTemplate> {
    const zone = await this.requireZone(zoneId);
    this.buildCheckedTemplateConfig(template, zone.rulesConfig);

    const apply = { zone, template };
    const dropped = await this.droppedDevices.findByPlan(apply);
    const heatLeftOn = await this.droppedDevices.endHeatOn(
      dropped['end-on'],
      apply,
    );
    const switchedOff = await this.droppedDevices.switchOff(
      dropped['switch-off'],
      apply,
    );
    const held = this.droppedDevices.reportHeld(dropped['leave-held'], apply);
    const replaced = await this.saveTemplate(zoneId, template, changedFrom);
    return {
      ...replaced,
      droppedDevices: [...switchedOff, ...heatLeftOn, ...held],
    };
  }

  private async requireZone(zoneId: string): Promise<ZoneEntity> {
    const zone = await this.zones.findOneBy({ id: zoneId });
    if (!zone) throw buildZoneNotFoundError(zoneId);
    return zone;
  }

  private async saveTemplate(
    zoneId: string,
    template: RuleTemplate,
    changedFrom: string,
  ): Promise<ReplacedRulesConfig> {
    const replaced = await this.ruleChanges.replaceRulesConfig({
      zoneId,
      template: template.id,
      changedFrom,
      changedAt: this.clock.now(),
      buildRulesConfig: (rulesConfigBefore) =>
        this.buildCheckedTemplateConfig(template, rulesConfigBefore),
    });
    if (replaced === null) throw buildZoneNotFoundError(zoneId);
    this.realtime.publishZoneState(replaced.zone);
    return replaced;
  }

  private buildCheckedTemplateConfig(
    template: RuleTemplate,
    rulesConfigBefore: unknown,
  ): ZoneRulesConfig {
    return requireParsedConfig(
      parseTemplateRulesConfig(
        template,
        this.keepZoneTimezone(rulesConfigBefore),
      ),
      `The ${template.displayName} template's rules would not parse`,
    );
  }

  // A zone whose stored timezone is unreadable starts again on the server's own, as a new zone does.
  private keepZoneTimezone(rulesConfigBefore: unknown): string {
    const stored = readStoredTimezone(rulesConfigBefore);
    return (
      (stored === null ? null : resolveIanaTimezone(stored)) ??
      resolveDefaultTimezone(this.config)
    );
  }

  // Checked first so the usual clash is a clear 409; the unique constraint still catches a race.
  private async assertSlugIsFree(slug: string): Promise<void> {
    if (await this.zones.existsBy({ slug })) throw buildSlugTakenError(slug);
  }

  private async insertZone(fields: NewZoneFields): Promise<ZoneEntity> {
    try {
      return await this.zones.save(this.zones.create(fields));
    } catch (error) {
      if (isUniqueViolation(error)) throw buildSlugTakenError(fields.slug);
      throw error;
    }
  }
}

function toZone(row: ZoneEntity): Zone {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.displayName,
    rulesConfig: row.rulesConfig,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function assertIsKebabCase(slug: string): void {
  if (ZONE_SLUG_PATTERN.test(slug)) return;
  throw new BadRequestException({
    code: ApiErrorCode.ZoneSlugInvalid,
    message: `"${slug}" is not a slug: use lowercase letters and digits joined by single hyphens, such as "seed-room".`,
  });
}

function requireIanaTimezone(name: string): string {
  const timezone = resolveIanaTimezone(name);
  if (timezone !== null) return timezone;
  throw new BadRequestException({
    code: ApiErrorCode.TimezoneUnknown,
    message: `"${name}" is not an IANA timezone name, such as "America/Vancouver".`,
  });
}

// The same check the rules engine applies, so a zone it would refuse is never written.
function buildCheckedRulesConfig(timezone: string): ZoneRulesConfig {
  return requireParsedConfig(
    parseZoneRulesConfig(buildRulesOffConfig(timezone)),
    "A new zone's rules would not parse",
  );
}

function requireParsedConfig(
  parsed: ParsedRulesConfig,
  refusal: string,
): ZoneRulesConfig {
  if (parsed.ok) return parsed.config;
  throw new InternalServerErrorException({
    code: ApiErrorCode.ValidationFailed,
    message: `${refusal}: ${parsed.errors.join('; ')}`,
  });
}

function requireRuleTemplate(templateId: string): RuleTemplate {
  const template = isRuleTemplateId(templateId)
    ? findRuleTemplate(templateId)
    : undefined;
  if (template) return template;
  throw new BadRequestException({
    code: ApiErrorCode.RuleTemplateUnknown,
    message: `"${templateId}" is not a rule template: use one of ${RULE_TEMPLATES.map((known) => known.id).join(', ')}.`,
  });
}

function readStoredTimezone(rulesConfig: unknown): string | null {
  if (typeof rulesConfig !== 'object' || rulesConfig === null) return null;
  const timezone = (rulesConfig as { timezone?: unknown }).timezone;
  return typeof timezone === 'string' ? timezone : null;
}

function buildZoneNotFoundError(zoneId: string): NotFoundException {
  return new NotFoundException({
    code: ApiErrorCode.NotFound,
    message: `No zone has the id ${zoneId}.`,
  });
}

function buildSlugTakenError(slug: string): ConflictException {
  return new ConflictException({
    code: ApiErrorCode.ZoneSlugTaken,
    message: `A zone with the slug "${slug}" already exists.`,
  });
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = error.driverError as { code?: unknown } | undefined;
  return driverError?.code === UNIQUE_VIOLATION;
}

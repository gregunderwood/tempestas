import { ConfigService } from '@nestjs/config';
import { QueryFailedError, type Repository } from 'typeorm';
import {
  ApiErrorCode,
  DeviceRole,
  type Zone,
  type ZoneRuleChange,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import { RulesTurn } from '../common/rules-turn';
import type { DeviceEntity } from '../devices/models';
import type { HardwareService } from '../hardware/hardware.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import {
  buildDevice,
  buildDroppedDevicesBench,
  OFF_LEVEL,
  ON_LEVEL,
  RESTING,
  RUNNING,
  WITHIN_MINIMUM_OFF_TIME,
  type BenchOptions,
} from './dropped-devices.fixtures';
import type { ZoneEntity } from './models';
import type {
  ReplacedRulesConfig,
  RulesConfigReplacement,
  ZoneRuleChangeStore,
} from './zone-rule-change-store';
import { ZonesService } from './zones.service';

const templateParsing = vi.hoisted(() => ({ isRefused: false }));

vi.mock('../rules/rule-templates', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../rules/rule-templates')>();
  return {
    ...original,
    parseTemplateRulesConfig: (
      ...parameters: Parameters<typeof original.parseTemplateRulesConfig>
    ) =>
      templateParsing.isRefused
        ? { ok: false, errors: ['rules.heater.onAtC must be a number'] }
        : original.parseTemplateRulesConfig(...parameters),
  };
});

const CONFIG = {
  enabledRoles: ['heater'],
  sensorPolicy: { default: { source: 'min', maxAgeMs: 120_000 } },
  rules: {
    heater: {
      kind: 'thermostat',
      mode: 'heat',
      onAtC: 2,
      offAtC: 5,
      onStale: 'on',
    },
  },
  timezone: 'America/Vancouver',
} as ZoneRulesConfig;

const SAVED_AT = new Date('2026-12-08T18:00:00Z');

const SEED_ROOM = {
  slug: 'seed-room',
  displayName: 'Seed room',
  timezone: 'America/Edmonton',
};

const APPLIED_AT = new Date('2026-12-27T20:15:00Z');
const GREENHOUSE_ID = '6f1c1a52-0d54-4c55-9d43-2f7c1f0e6a10';
const WORKSHOP_ADDRESS = '192.168.10.20';

const GREENHOUSE_BEFORE = {
  enabledRoles: ['lights'],
  sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
  daylight: { start: '07:00', end: '17:00' },
  rules: {
    lights: {
      kind: 'daylight-thermostat',
      mode: 'heat',
      onAtC: 26,
      offAtC: 27,
      onStale: 'hold',
    },
  },
  timezone: 'America/Edmonton',
};

interface ServiceOptions {
  isLeader?: boolean;
  isSlugTaken?: boolean;
  saveError?: unknown;
  rows?: Partial<ZoneEntity>[];
  storedRulesConfigs?: Map<string, unknown>;
  devices?: DeviceEntity[];
  bench?: BenchOptions;
  rulesTurn?: RulesTurn;
}

// Behaves as the Postgres store does: a builder that throws leaves the zone and the log untouched.
class FakeRuleChangeStore {
  readonly changes: ZoneRuleChange[] = [];

  saveError: Error | null = null;

  constructor(readonly storedRulesConfigs: Map<string, unknown>) {}

  async replaceRulesConfig(
    replacement: RulesConfigReplacement,
  ): Promise<ReplacedRulesConfig | null> {
    if (this.saveError) throw this.saveError;
    if (!this.storedRulesConfigs.has(replacement.zoneId)) return null;
    const rulesConfigBefore = this.storedRulesConfigs.get(replacement.zoneId);
    const rulesConfigAfter = replacement.buildRulesConfig(rulesConfigBefore);
    this.storedRulesConfigs.set(replacement.zoneId, rulesConfigAfter);
    const change: ZoneRuleChange = {
      id: `change-${this.changes.length + 1}`,
      zoneId: replacement.zoneId,
      template: replacement.template,
      templateName: replacement.template,
      rulesConfigBefore,
      rulesConfigAfter,
      changedFrom: replacement.changedFrom,
      changedAt: replacement.changedAt.toISOString(),
    };
    this.changes.push(change);
    const zone: Zone = {
      id: replacement.zoneId,
      slug: 'greenhouse',
      displayName: 'Greenhouse',
      rulesConfig: rulesConfigAfter,
      updatedAt: replacement.changedAt.toISOString(),
    };
    return { zone, change };
  }

  async findChanges(zoneId: string): Promise<ZoneRuleChange[]> {
    return this.changes.filter((change) => change.zoneId === zoneId);
  }
}

function makeService(options: ServiceOptions = {}) {
  const storedRulesConfigs =
    options.storedRulesConfigs ??
    new Map<string, unknown>([[GREENHOUSE_ID, GREENHOUSE_BEFORE]]);
  const ruleChanges = new FakeRuleChangeStore(storedRulesConfigs);
  const find = vi.fn().mockResolvedValue(options.rows ?? []);
  const existsBy = vi.fn(async (where: { slug?: string; id?: string }) =>
    where.id === undefined
      ? (options.isSlugTaken ?? false)
      : storedRulesConfigs.has(where.id),
  );
  const findOneBy = vi.fn(async ({ id }: { id: string }) =>
    storedRulesConfigs.has(id)
      ? {
          id,
          slug: 'greenhouse',
          displayName: 'Greenhouse',
          rulesConfig: storedRulesConfigs.get(id),
        }
      : null,
  );
  const { droppedDevices, setPin } = buildDroppedDevicesBench(
    options.devices ?? [],
    options.bench,
  );
  const create = vi.fn((fields: Partial<ZoneEntity>) => fields);
  const save = vi.fn(async (fields: Partial<ZoneEntity>) => {
    if (options.saveError) throw options.saveError;
    return { ...fields, id: 'new-zone-id', updatedAt: SAVED_AT };
  });
  const publishZoneState = vi.fn();
  const service = new ZonesService(
    {
      find,
      findOneBy,
      existsBy,
      create,
      save,
    } as unknown as Repository<ZoneEntity>,
    { isLeader: options.isLeader ?? true } as HardwareService,
    { publishZoneState } as unknown as RealtimeGateway,
    new ConfigService({ TEMPESTAS_TZ: 'America/Winnipeg' }),
    ruleChanges as unknown as ZoneRuleChangeStore,
    new FixedClock(APPLIED_AT),
    options.rulesTurn ?? new RulesTurn(),
    droppedDevices,
  );
  return { service, find, save, publishZoneState, ruleChanges, setPin };
}

function buildUniqueViolation(): QueryFailedError {
  return new QueryFailedError('INSERT INTO zones', [], {
    code: '23505',
  } as unknown as Error);
}

describe('ZonesService', () => {
  it('returns each zone with its config as stored and when it last changed', async () => {
    const { service, find } = makeService({
      rows: [
        {
          id: 'z1',
          slug: 'pumphouse',
          displayName: 'Pumphouse',
          rulesConfig: CONFIG,
          updatedAt: new Date('2026-11-17T23:15:57Z'),
        },
      ],
    });

    expect(await service.findAll()).toEqual([
      {
        id: 'z1',
        slug: 'pumphouse',
        displayName: 'Pumphouse',
        rulesConfig: CONFIG,
        updatedAt: '2026-11-17T23:15:57.000Z',
      },
    ]);
    expect(find).toHaveBeenCalledWith({ order: { slug: 'ASC' } });
  });

  it("starts a new zone on the server's own timezone", () => {
    const { service } = makeService();

    expect(service.findNewZoneDefaults()).toEqual({
      timezone: 'America/Winnipeg',
    });
  });

  describe('create', () => {
    it('creates a zone with every rule off on the chosen timezone', async () => {
      const { service, save } = makeService();

      const zone = await service.create(SEED_ROOM);

      expect(zone).toEqual({
        id: 'new-zone-id',
        slug: 'seed-room',
        displayName: 'Seed room',
        rulesConfig: {
          enabledRoles: [],
          sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
          rules: {},
          timezone: 'America/Edmonton',
        },
        updatedAt: SAVED_AT.toISOString(),
      });
      expect(save).toHaveBeenCalledOnce();
    });

    it('publishes the new zone, so every open zones page shows it', async () => {
      const { service, publishZoneState } = makeService();

      const zone = await service.create(SEED_ROOM);

      expect(publishZoneState).toHaveBeenCalledWith(zone);
    });

    it('trims the name and stores the timezone by its proper name', async () => {
      const { service } = makeService();

      const zone = await service.create({
        ...SEED_ROOM,
        displayName: '  Seed room  ',
        timezone: 'america/vancouver',
      });

      expect(zone.displayName).toBe('Seed room');
      expect(zone.rulesConfig.timezone).toBe('America/Vancouver');
    });

    it.each(['Seed Room', 'seed_room', 'seed--room', '-seed', 'seed-', ''])(
      'refuses the slug %j as not kebab-case',
      async (slug) => {
        const { service, save } = makeService();

        await expect(
          service.create({ ...SEED_ROOM, slug }),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: ApiErrorCode.ZoneSlugInvalid },
        });
        expect(save).not.toHaveBeenCalled();
      },
    );

    it.each(['Mars/Olympus', '+05:00', '', 'Not a zone'])(
      'refuses the timezone %j as not an IANA name',
      async (timezone) => {
        const { service, save } = makeService();

        await expect(
          service.create({ ...SEED_ROOM, timezone }),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: ApiErrorCode.TimezoneUnknown },
        });
        expect(save).not.toHaveBeenCalled();
      },
    );

    it('refuses a slug another zone already has', async () => {
      const { service, save, publishZoneState } = makeService({
        isSlugTaken: true,
      });

      await expect(service.create(SEED_ROOM)).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.ZoneSlugTaken },
      });
      expect(save).not.toHaveBeenCalled();
      expect(publishZoneState).not.toHaveBeenCalled();
    });

    it('refuses a slug taken between the check and the insert', async () => {
      const { service, publishZoneState } = makeService({
        saveError: buildUniqueViolation(),
      });

      await expect(service.create(SEED_ROOM)).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.ZoneSlugTaken },
      });
      expect(publishZoneState).not.toHaveBeenCalled();
    });

    it('passes on a database failure that is not a clash', async () => {
      const failure = new Error('connection lost');
      const { service } = makeService({ saveError: failure });

      await expect(service.create(SEED_ROOM)).rejects.toBe(failure);
    });

    it('refuses on a follower, which writes no policy', async () => {
      const { service, save } = makeService({ isLeader: false });

      await expect(service.create(SEED_ROOM)).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.ControllerIsFollower },
      });
      expect(save).not.toHaveBeenCalled();
    });
  });
  describe('rule templates', () => {
    afterEach(() => {
      templateParsing.isRefused = false;
    });

    it('lists frost protection and greenhouse CO2', () => {
      const { service } = makeService();

      expect(
        service.listRuleTemplates().map((template) => template.id),
      ).toEqual(['frost-protection', 'greenhouse-co2']);
    });

    it('applies frost protection, keeping the zone’s timezone', async () => {
      const { service, ruleChanges } = makeService();

      const applied = await service.applyRuleTemplate(
        GREENHOUSE_ID,
        'frost-protection',
        WORKSHOP_ADDRESS,
      );

      expect(applied.zone.rulesConfig).toEqual({
        enabledRoles: ['heater', 'heat_tape'],
        sensorPolicy: { default: { source: 'min', maxAgeMs: 120_000 } },
        rules: {
          heat_tape: {
            kind: 'thermostat',
            mode: 'heat',
            onAtC: 4,
            offAtC: 6,
            onStale: 'on',
          },
          heater: {
            kind: 'thermostat',
            mode: 'heat',
            onAtC: 2,
            offAtC: 5,
            onStale: 'on',
          },
        },
        timezone: 'America/Edmonton',
      });
      expect(ruleChanges.storedRulesConfigs.get(GREENHOUSE_ID)).toEqual(
        applied.zone.rulesConfig,
      );
    });

    it('logs one change with the config before and after, where from and when', async () => {
      const { service, ruleChanges } = makeService();

      const applied = await service.applyRuleTemplate(
        GREENHOUSE_ID,
        'greenhouse-co2',
        WORKSHOP_ADDRESS,
      );

      expect(ruleChanges.changes).toEqual([applied.change]);
      expect(applied.change).toMatchObject({
        zoneId: GREENHOUSE_ID,
        template: 'greenhouse-co2',
        rulesConfigBefore: GREENHOUSE_BEFORE,
        rulesConfigAfter: applied.zone.rulesConfig,
        changedFrom: WORKSHOP_ADDRESS,
        changedAt: APPLIED_AT.toISOString(),
      });
    });

    it('publishes the zone, so every open zones page shows its new rules', async () => {
      const { service, publishZoneState } = makeService();

      const applied = await service.applyRuleTemplate(
        GREENHOUSE_ID,
        'frost-protection',
        WORKSHOP_ADDRESS,
      );

      expect(publishZoneState).toHaveBeenCalledExactlyOnceWith(applied.zone);
    });

    it.each([
      ['no timezone', { enabledRoles: [] }],
      ['a timezone that is not one', { timezone: 'Mars/Olympus' }],
      ['a config that is not an object', 'garbage'],
    ])(
      'starts a zone stored with %s on the server’s own timezone',
      async (_description, storedRulesConfig) => {
        const { service } = makeService({
          storedRulesConfigs: new Map([[GREENHOUSE_ID, storedRulesConfig]]),
        });

        const applied = await service.applyRuleTemplate(
          GREENHOUSE_ID,
          'frost-protection',
          WORKSHOP_ADDRESS,
        );

        expect(applied.zone.rulesConfig.timezone).toBe('America/Winnipeg');
      },
    );

    it('refuses on a follower and saves nothing', async () => {
      const { service, ruleChanges, publishZoneState } = makeService({
        isLeader: false,
      });

      await expect(
        service.applyRuleTemplate(
          GREENHOUSE_ID,
          'frost-protection',
          WORKSHOP_ADDRESS,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.ControllerIsFollower },
      });
      expect(ruleChanges.storedRulesConfigs.get(GREENHOUSE_ID)).toBe(
        GREENHOUSE_BEFORE,
      );
      expect(ruleChanges.changes).toEqual([]);
      expect(publishZoneState).not.toHaveBeenCalled();
    });

    it.each(['make-it-warm', 'toString', ''])(
      'refuses the unknown template %j and saves nothing',
      async (templateId) => {
        const { service, ruleChanges } = makeService();

        await expect(
          service.applyRuleTemplate(
            GREENHOUSE_ID,
            templateId,
            WORKSHOP_ADDRESS,
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: ApiErrorCode.RuleTemplateUnknown },
        });
        expect(ruleChanges.changes).toEqual([]);
      },
    );

    it('refuses a zone that does not exist', async () => {
      const { service, publishZoneState } = makeService();

      await expect(
        service.applyRuleTemplate(
          '00000000-0000-0000-0000-000000000000',
          'frost-protection',
          WORKSHOP_ADDRESS,
        ),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: ApiErrorCode.NotFound },
      });
      expect(publishZoneState).not.toHaveBeenCalled();
    });

    it('saves and logs nothing when the rules engine would refuse the result', async () => {
      templateParsing.isRefused = true;
      const { service, ruleChanges, publishZoneState } = makeService();

      await expect(
        service.applyRuleTemplate(
          GREENHOUSE_ID,
          'frost-protection',
          WORKSHOP_ADDRESS,
        ),
      ).rejects.toMatchObject({
        status: 500,
        response: { code: ApiErrorCode.ValidationFailed },
      });
      expect(ruleChanges.storedRulesConfigs.get(GREENHOUSE_ID)).toBe(
        GREENHOUSE_BEFORE,
      );
      expect(ruleChanges.changes).toEqual([]);
      expect(publishZoneState).not.toHaveBeenCalled();
    });

    it('lists a zone’s rule changes', async () => {
      const { service } = makeService();
      const applied = await service.applyRuleTemplate(
        GREENHOUSE_ID,
        'frost-protection',
        WORKSHOP_ADDRESS,
      );

      expect(await service.findRuleChanges(GREENHOUSE_ID)).toEqual([
        applied.change,
      ]);
    });

    it('refuses the rule changes of a zone that does not exist', async () => {
      const { service } = makeService();

      await expect(
        service.findRuleChanges('00000000-0000-0000-0000-000000000000'),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('hands out copies of the templates, so a caller cannot change them', () => {
      const { service } = makeService();

      service
        .listRuleTemplates()[0]
        .rulesConfig.enabledRoles.push(DeviceRole.Lights);

      expect(service.listRuleTemplates()[0].rulesConfig.enabledRoles).toEqual([
        'heater',
        'heat_tape',
      ]);
    });
  });

  describe('what a template stops driving', () => {
    const BURNER_PIN = 5;
    const HEATER_PIN = 6;
    const OWNS_THE_BURNER = {
      ...GREENHOUSE_BEFORE,
      enabledRoles: ['co2_generator'],
    };

    function buildBurner(overrides: Partial<DeviceEntity> = {}): DeviceEntity {
      return buildDevice({
        id: 'burner',
        role: DeviceRole.Co2Generator,
        gpio: BURNER_PIN,
        ...RUNNING,
        ...overrides,
      });
    }

    function buildHeater(overrides: Partial<DeviceEntity> = {}): DeviceEntity {
      return buildDevice({
        id: 'heater',
        role: DeviceRole.Heater,
        gpio: HEATER_PIN,
        ...RESTING,
        ...overrides,
      });
    }

    function makeZoneDriving(
      rulesConfig: unknown,
      options: Omit<ServiceOptions, 'storedRulesConfigs'>,
    ) {
      return makeService({
        ...options,
        storedRulesConfigs: new Map([[GREENHOUSE_ID, rulesConfig]]),
      });
    }

    it('switches the burner off before the new rules are saved, so a restart between leaves the old ones in charge', async () => {
      const rulesWhenCommanded: unknown[] = [];
      const made = makeZoneDriving(OWNS_THE_BURNER, {
        devices: [buildBurner()],
        bench: {
          onCommand: () =>
            rulesWhenCommanded.push(
              made.ruleChanges.storedRulesConfigs.get(GREENHOUSE_ID),
            ),
        },
      });

      const applied = await made.service.applyRuleTemplate(
        GREENHOUSE_ID,
        'frost-protection',
        WORKSHOP_ADDRESS,
      );

      expect(applied.droppedDevices).toEqual([
        expect.objectContaining({
          deviceName: 'burner',
          outcome: 'switched-off',
        }),
      ]);
      expect(rulesWhenCommanded).toEqual([OWNS_THE_BURNER]);
      expect(made.ruleChanges.storedRulesConfigs.get(GREENHOUSE_ID)).toEqual(
        applied.zone.rulesConfig,
      );
    });

    it('switches resting heat on while the old rules still drive it', async () => {
      const rulesWhenCommanded: unknown[] = [];
      const made = makeZoneDriving(CONFIG, {
        devices: [buildHeater()],
        bench: {
          onCommand: () =>
            rulesWhenCommanded.push(
              made.ruleChanges.storedRulesConfigs.get(GREENHOUSE_ID),
            ),
        },
      });

      const applied = await made.service.applyRuleTemplate(
        GREENHOUSE_ID,
        'greenhouse-co2',
        WORKSHOP_ADDRESS,
      );

      expect(applied.droppedDevices).toEqual([
        expect.objectContaining({
          deviceName: 'heater',
          outcome: 'switched-on',
        }),
      ]);
      expect(rulesWhenCommanded).toEqual([CONFIG]);
    });

    it('keeps the old rules when heat cannot be confirmed on', async () => {
      const { service, ruleChanges, publishZoneState, setPin } =
        makeZoneDriving(
          { ...CONFIG, enabledRoles: ['heater', 'exhaust_fan'] },
          {
            devices: [
              buildHeater(WITHIN_MINIMUM_OFF_TIME),
              buildDevice({
                id: 'fan',
                role: DeviceRole.ExhaustFan,
                gpio: 13,
                ...RUNNING,
              }),
            ],
          },
        );

      await expect(
        service.applyRuleTemplate(
          GREENHOUSE_ID,
          'greenhouse-co2',
          WORKSHOP_ADDRESS,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: ApiErrorCode.HeatNotConfirmedOn },
      });
      expect(ruleChanges.changes).toEqual([]);
      expect(publishZoneState).not.toHaveBeenCalled();
      expect(setPin).not.toHaveBeenCalled();
    });

    it('applies the template even when the burner cannot be confirmed off, and names it', async () => {
      const { service, ruleChanges } = makeZoneDriving(OWNS_THE_BURNER, {
        devices: [buildBurner()],
        bench: {
          failuresByPin: new Map([[BURNER_PIN, new Error('no answer')]]),
        },
      });

      const applied = await service.applyRuleTemplate(
        GREENHOUSE_ID,
        'frost-protection',
        WORKSHOP_ADDRESS,
      );

      expect(applied.droppedDevices).toEqual([
        expect.objectContaining({
          deviceName: 'burner',
          outcome: 'not-confirmed-off',
          reason: 'no answer',
        }),
      ]);
      expect(ruleChanges.changes).toHaveLength(1);
    });

    it('touches nothing a person holds, and names it', async () => {
      const { service, setPin } = makeZoneDriving(OWNS_THE_BURNER, {
        devices: [buildBurner({ rulesEnabled: false })],
      });

      const applied = await service.applyRuleTemplate(
        GREENHOUSE_ID,
        'frost-protection',
        WORKSHOP_ADDRESS,
      );

      expect(applied.droppedDevices[0].outcome).toBe('held-by-hand');
      expect(setPin).not.toHaveBeenCalled();
    });

    it.each([
      [
        'the burner off',
        OWNS_THE_BURNER,
        buildBurner(),
        'frost-protection',
        OFF_LEVEL,
      ],
      ['heat on', CONFIG, buildHeater(), 'greenhouse-co2', ON_LEVEL],
    ])(
      'leaves %s and the old rules driving it when the save fails',
      async (_description, rulesConfig, device, templateId, level) => {
        const { service, ruleChanges, publishZoneState, setPin } =
          makeZoneDriving(rulesConfig, { devices: [device] });
        ruleChanges.saveError = new Error('connection lost');

        await expect(
          service.applyRuleTemplate(
            GREENHOUSE_ID,
            templateId,
            WORKSHOP_ADDRESS,
          ),
        ).rejects.toThrow('connection lost');
        expect(setPin).toHaveBeenCalledExactlyOnceWith(
          'sim-pi',
          expect.objectContaining({ level }),
        );
        expect(ruleChanges.storedRulesConfigs.get(GREENHOUSE_ID)).toBe(
          rulesConfig,
        );
        expect(publishZoneState).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['on a follower', { isLeader: false }, GREENHOUSE_ID, 'greenhouse-co2'],
      ['for an unknown template', {}, GREENHOUSE_ID, 'make-it-warm'],
      ['for an unknown zone', {}, 'no-such-zone', 'greenhouse-co2'],
    ])(
      'switches nothing %s',
      async (_description, options, zoneId, templateId) => {
        const { service, setPin } = makeZoneDriving(CONFIG, {
          ...options,
          devices: [buildHeater()],
        });

        await expect(
          service.applyRuleTemplate(zoneId, templateId, WORKSHOP_ADDRESS),
        ).rejects.toThrow();
        expect(setPin).not.toHaveBeenCalled();
      },
    );

    it('switches nothing when the new rules would not parse', async () => {
      templateParsing.isRefused = true;
      const { service, setPin } = makeZoneDriving(CONFIG, {
        devices: [buildHeater()],
      });

      await expect(
        service.applyRuleTemplate(
          GREENHOUSE_ID,
          'greenhouse-co2',
          WORKSHOP_ADDRESS,
        ),
      ).rejects.toMatchObject({ status: 500 });
      templateParsing.isRefused = false;
      expect(setPin).not.toHaveBeenCalled();
    });

    it('waits for a rules cycle that is running before it switches anything', async () => {
      const rulesTurn = new RulesTurn();
      let finishCycle: () => void = () => undefined;
      void rulesTurn.run(
        () => new Promise<void>((resolve) => (finishCycle = resolve)),
      );
      const { service, setPin } = makeZoneDriving(OWNS_THE_BURNER, {
        devices: [buildBurner()],
        rulesTurn,
      });

      const applying = service.applyRuleTemplate(
        GREENHOUSE_ID,
        'frost-protection',
        WORKSHOP_ADDRESS,
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(setPin).not.toHaveBeenCalled();

      finishCycle();
      await applying;
      expect(setPin).toHaveBeenCalledOnce();
    });
  });
});

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import type { RuleDecision } from '@tempestas/domain';
import { describeError } from '../common/describe-error';
import { StaleSensorPeriodEntity } from './models';
import {
  findStaleSensorHolds,
  hasStaleSensorPeriodChanges,
  planStaleSensorPeriodChanges,
  type OpenStaleSensorPeriod,
  type StaleSensorHold,
  type StaleSensorPeriodChanges,
} from './stale-sensor-periods';

export interface RecordedZone {
  id: string;
  slug: string;
}

// History only: nothing here can change, delay or fail a decision. See docs/Infrastructure/Reports.md
@Injectable()
export class StaleSensorPeriodLog {
  private readonly logger = new Logger(StaleSensorPeriodLog.name);
  // Seeded from the table, so a period open before a restart carries on rather than starting again.
  private openPeriodsByZone: Map<string, OpenStaleSensorPeriod[]> | null = null;

  constructor(
    @InjectRepository(StaleSensorPeriodEntity)
    private readonly periods: Repository<StaleSensorPeriodEntity>,
  ) {}

  async recordEvaluation(
    zone: RecordedZone,
    decisions: readonly RuleDecision[],
    evaluatedAt: Date,
  ): Promise<void> {
    try {
      await this.recordChanges(zone, decisions, evaluatedAt);
    } catch (error: unknown) {
      // Re-read next time, since a failure part way may have written some of the changes.
      this.openPeriodsByZone = null;
      this.logger.error(
        `Recording stale-sensor periods failed: ${describeError(error)}`,
      );
    }
  }

  // A follower holds nothing, so a period it left open when it stopped leading has ended.
  async closeOpenPeriods(at: Date): Promise<void> {
    try {
      const closed = await this.periods.update(
        { endedAt: IsNull() },
        { endedAt: at },
      );
      this.openPeriodsByZone = null;
      if (closed.affected) {
        this.logger.log(
          `Closed ${closed.affected} stale-sensor period(s) left open before this box followed`,
        );
      }
    } catch (error: unknown) {
      this.logger.error(
        `Closing open stale-sensor periods failed: ${describeError(error)}`,
      );
    }
  }

  private async recordChanges(
    zone: RecordedZone,
    decisions: readonly RuleDecision[],
    evaluatedAt: Date,
  ): Promise<void> {
    const openPeriodsByZone = await this.readOpenPeriodsByZone();
    const openPeriods = openPeriodsByZone.get(zone.id) ?? [];
    const changes = planStaleSensorPeriodChanges(
      openPeriods,
      findStaleSensorHolds(decisions),
    );
    if (!hasStaleSensorPeriodChanges(changes)) return;

    await this.closePeriods(zone, changes.toClose, evaluatedAt);
    const opened = await this.openPeriods(zone, changes.toOpen, evaluatedAt);
    openPeriodsByZone.set(zone.id, [
      ...keepUnclosed(openPeriods, changes),
      ...opened,
    ]);
  }

  // Closed before any is opened, so a policy change never has two open rows for one role.
  private async closePeriods(
    zone: RecordedZone,
    periods: readonly OpenStaleSensorPeriod[],
    endedAt: Date,
  ): Promise<void> {
    for (const period of periods) {
      await this.periods.update({ id: period.id }, { endedAt });
      this.logger.log(
        `Stale-sensor period for "${period.role}" in zone "${zone.slug}" (${period.policy}) ended`,
      );
    }
  }

  private async openPeriods(
    zone: RecordedZone,
    holds: readonly StaleSensorHold[],
    startedAt: Date,
  ): Promise<OpenStaleSensorPeriod[]> {
    const opened: OpenStaleSensorPeriod[] = [];
    for (const hold of holds) {
      const inserted = await this.periods.insert({
        zoneId: zone.id,
        role: hold.role,
        policy: hold.policy,
        startedAt,
        endedAt: null,
      });
      opened.push({ ...hold, id: readInsertedId(inserted.identifiers) });
      this.logger.log(
        `Stale-sensor period for "${hold.role}" in zone "${zone.slug}" (${hold.policy}) started`,
      );
    }
    return opened;
  }

  private async readOpenPeriodsByZone(): Promise<
    Map<string, OpenStaleSensorPeriod[]>
  > {
    if (this.openPeriodsByZone) return this.openPeriodsByZone;
    const rows = await this.periods.find({ where: { endedAt: IsNull() } });
    const openPeriodsByZone = new Map<string, OpenStaleSensorPeriod[]>();
    for (const row of rows) {
      const zonePeriods = openPeriodsByZone.get(row.zoneId) ?? [];
      zonePeriods.push({ id: row.id, role: row.role, policy: row.policy });
      openPeriodsByZone.set(row.zoneId, zonePeriods);
    }
    this.openPeriodsByZone = openPeriodsByZone;
    return openPeriodsByZone;
  }
}

function keepUnclosed(
  openPeriods: readonly OpenStaleSensorPeriod[],
  changes: StaleSensorPeriodChanges,
): OpenStaleSensorPeriod[] {
  return openPeriods.filter((period) => !changes.toClose.includes(period));
}

function readInsertedId(
  identifiers: readonly Record<string, unknown>[],
): string {
  const insertedId = identifiers[0]?.['id'];
  if (typeof insertedId !== 'string') {
    throw new Error('insert returned no id');
  }
  return insertedId;
}

import { Logger } from '@nestjs/common';
import { DeviceRole, type RuleDecision } from '@tempestas/domain';
import { StaleSensorPeriodLog } from './stale-sensor-period-log.service';
import {
  fakeStaleSensorPeriodTable,
  type StaleSensorPeriodRow,
} from './stale-sensor-period-table.fixtures';

const PUMPHOUSE = { id: 'zone-pumphouse', slug: 'pumphouse' };
const GREENHOUSE = { id: 'zone-greenhouse', slug: 'greenhouse' };
const NINE_PM = new Date('2026-11-27T04:00:00Z');
const TEN_PM = new Date('2026-11-27T05:00:00Z');
const ELEVEN_PM = new Date('2026-11-27T06:00:00Z');

const HEATER_HELD: RuleDecision = {
  role: DeviceRole.Heater,
  desired: 'noop',
  reason: 'sensor-stale',
  sourceNodeIds: ['patji'],
};
const HEATER_FORCED_ON: RuleDecision = {
  ...HEATER_HELD,
  desired: 'on',
  reason: 'stale-failsafe',
};
const HEATER_ON_FRESH_READINGS: RuleDecision = {
  ...HEATER_HELD,
  desired: 'on',
  reason: 'temp-below-setpoint',
};

function openHeaterHold(
  overrides: Partial<StaleSensorPeriodRow> = {},
): StaleSensorPeriodRow {
  return {
    id: 'period-before-restart',
    zoneId: PUMPHOUSE.id,
    role: DeviceRole.Heater,
    policy: 'hold',
    startedAt: NINE_PM,
    endedAt: null,
    ...overrides,
  };
}

describe('StaleSensorPeriodLog', () => {
  it('writes one row for a stale stretch however many evaluations it lasts, and closes it when readings return', async () => {
    const table = fakeStaleSensorPeriodTable();
    const log = new StaleSensorPeriodLog(table.repository);

    await log.recordEvaluation(PUMPHOUSE, [HEATER_HELD], NINE_PM);
    await log.recordEvaluation(PUMPHOUSE, [HEATER_HELD], TEN_PM);
    await log.recordEvaluation(
      PUMPHOUSE,
      [HEATER_ON_FRESH_READINGS],
      ELEVEN_PM,
    );

    expect(table.rows).toEqual([
      {
        id: 'period-1',
        zoneId: PUMPHOUSE.id,
        role: DeviceRole.Heater,
        policy: 'hold',
        startedAt: NINE_PM,
        endedAt: ELEVEN_PM,
      },
    ]);
  });

  it('keeps each zone to its own periods', async () => {
    const table = fakeStaleSensorPeriodTable();
    const log = new StaleSensorPeriodLog(table.repository);

    await log.recordEvaluation(PUMPHOUSE, [HEATER_HELD], NINE_PM);
    await log.recordEvaluation(GREENHOUSE, [], NINE_PM);

    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].endedAt).toBeNull();
  });

  it('records a policy edited mid-outage as two periods', async () => {
    const table = fakeStaleSensorPeriodTable();
    const log = new StaleSensorPeriodLog(table.repository);

    await log.recordEvaluation(PUMPHOUSE, [HEATER_HELD], NINE_PM);
    await log.recordEvaluation(PUMPHOUSE, [HEATER_FORCED_ON], TEN_PM);

    expect(
      table.rows.map((row) => [row.policy, row.startedAt, row.endedAt]),
    ).toEqual([
      ['hold', NINE_PM, TEN_PM],
      ['on', TEN_PM, null],
    ]);
  });

  describe('after a restart', () => {
    it('carries on a period still stale on the same policy, without a second row', async () => {
      const table = fakeStaleSensorPeriodTable([openHeaterHold()]);
      const log = new StaleSensorPeriodLog(table.repository);

      await log.recordEvaluation(PUMPHOUSE, [HEATER_HELD], TEN_PM);

      expect(table.rows).toEqual([openHeaterHold()]);
    });

    it('closes a period whose readings came back while it was down, at its first evaluation', async () => {
      const table = fakeStaleSensorPeriodTable([openHeaterHold()]);
      const log = new StaleSensorPeriodLog(table.repository);

      await log.recordEvaluation(PUMPHOUSE, [HEATER_ON_FRESH_READINGS], TEN_PM);

      expect(table.rows).toEqual([openHeaterHold({ endedAt: TEN_PM })]);
    });
  });

  describe('when the database fails', () => {
    it('logs, never throws, and writes the change once the database is back', async () => {
      const error = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const failing = fakeStaleSensorPeriodTable();
      failing.failWrites();
      const failingLog = new StaleSensorPeriodLog(failing.repository);

      await expect(
        failingLog.recordEvaluation(PUMPHOUSE, [HEATER_HELD], NINE_PM),
      ).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Recording stale-sensor periods failed'),
      );
      error.mockRestore();
    });

    it('re-reads the table after a failure, so a change it half wrote is not written twice', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const table = fakeStaleSensorPeriodTable();
      const log = new StaleSensorPeriodLog(table.repository);
      await log.recordEvaluation(PUMPHOUSE, [HEATER_HELD], NINE_PM);
      const insert = vi
        .spyOn(table.repository, 'insert')
        .mockRejectedValueOnce(new Error('database gone'));

      await log.recordEvaluation(PUMPHOUSE, [HEATER_FORCED_ON], TEN_PM);
      await log.recordEvaluation(PUMPHOUSE, [HEATER_FORCED_ON], ELEVEN_PM);

      expect(insert).toHaveBeenCalledTimes(2);
      expect(
        table.rows.map((row) => [row.policy, row.startedAt, row.endedAt]),
      ).toEqual([
        ['hold', NINE_PM, TEN_PM],
        ['on', ELEVEN_PM, null],
      ]);
      vi.restoreAllMocks();
    });
  });

  describe('closeOpenPeriods', () => {
    it('ends every open period at the given time and leaves closed ones alone', async () => {
      const closedEarlier = openHeaterHold({
        id: 'closed',
        endedAt: TEN_PM,
      });
      const table = fakeStaleSensorPeriodTable([
        closedEarlier,
        openHeaterHold({ id: 'open', startedAt: TEN_PM }),
      ]);
      const log = new StaleSensorPeriodLog(table.repository);

      await log.closeOpenPeriods(ELEVEN_PM);

      expect(table.rows.map((row) => row.endedAt)).toEqual([TEN_PM, ELEVEN_PM]);
    });

    it('logs and carries on when the database fails', async () => {
      const error = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const table = fakeStaleSensorPeriodTable([openHeaterHold()]);
      table.failWrites();
      const log = new StaleSensorPeriodLog(table.repository);

      await expect(log.closeOpenPeriods(ELEVEN_PM)).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Closing open stale-sensor periods failed'),
      );
      error.mockRestore();
    });
  });
});

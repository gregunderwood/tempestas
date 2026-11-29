import { DeviceRole, type ZoneStaleSensorPeriods } from '@tempestas/domain';
import {
  buildStaleSensorPeriodRows,
  describeStaleSensorPeriodCount,
} from './stale-sensor-period-rows';

function pumphouse(
  periods: ZoneStaleSensorPeriods['periods'],
): ZoneStaleSensorPeriods {
  return {
    zoneId: 'pumphouse',
    zoneName: 'Pumphouse',
    timezone: 'America/Regina',
    periods,
  };
}

describe('buildStaleSensorPeriodRows', () => {
  it("dates each period in the zone's timezone and says what the rules did", () => {
    const rows = buildStaleSensorPeriodRows(
      pumphouse([
        {
          role: DeviceRole.HeatTape,
          policy: 'hold',
          startedAt: '2026-11-24T18:00:00.000Z',
          endedAt: null,
        },
        {
          role: DeviceRole.Heater,
          policy: 'off',
          startedAt: '2026-11-12T08:35:00.000Z',
          endedAt: '2026-11-12T12:00:00.000Z',
        },
      ]),
    );
    expect(rows).toEqual([
      {
        startedAt: '2026-11-24T18:00:00.000Z',
        isOngoing: true,
        from: 'Tue 24 Nov, 12:00',
        to: 'Still stale',
        what: 'Heat tape held its last state',
      },
      {
        startedAt: '2026-11-12T08:35:00.000Z',
        isOngoing: false,
        from: 'Thu 12 Nov, 02:35',
        to: 'Thu 12 Nov, 06:00',
        what: 'Heater turned off',
      },
    ]);
  });
});

describe('describeStaleSensorPeriodCount', () => {
  it('says when there were none', () => {
    expect(describeStaleSensorPeriodCount(pumphouse([]), 30)).toBe(
      'No stale sensors in the last 30 days.',
    );
  });

  it('counts them, singular and plural', () => {
    const period = {
      role: DeviceRole.Heater,
      policy: 'on' as const,
      startedAt: '2026-11-12T08:35:00.000Z',
      endedAt: null,
    };
    expect(describeStaleSensorPeriodCount(pumphouse([period]), 7)).toBe(
      '1 stale-sensor period in the last 7 days.',
    );
    expect(describeStaleSensorPeriodCount(pumphouse([period, period]), 7)).toBe(
      '2 stale-sensor periods in the last 7 days.',
    );
  });
});

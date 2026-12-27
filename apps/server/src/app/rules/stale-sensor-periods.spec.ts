import { DeviceRole, type RuleDecision } from '@tempestas/domain';
import {
  findStaleSensorHolds,
  hasStaleSensorPeriodChanges,
  planStaleSensorPeriodChanges,
  type OpenStaleSensorPeriod,
} from './stale-sensor-periods';

function decision(overrides: Partial<RuleDecision>): RuleDecision {
  return {
    role: DeviceRole.Heater,
    desired: 'noop',
    reason: 'dead-band',
    sourceNodeIds: ['patji'],
    ...overrides,
  };
}

const OPEN_HEATER_HOLD: OpenStaleSensorPeriod = {
  id: 'period-1',
  role: DeviceRole.Heater,
  policy: 'hold',
};

describe('findStaleSensorHolds', () => {
  it('names the policy each stale decision applied', () => {
    expect(
      findStaleSensorHolds([
        decision({ role: DeviceRole.Heater, reason: 'sensor-stale' }),
        decision({
          role: DeviceRole.HeatTape,
          desired: 'on',
          reason: 'stale-failsafe',
        }),
        decision({
          role: DeviceRole.ExhaustFan,
          desired: 'off',
          reason: 'stale-failsafe',
        }),
      ]),
    ).toEqual([
      { role: DeviceRole.Heater, policy: 'hold' },
      { role: DeviceRole.HeatTape, policy: 'on' },
      { role: DeviceRole.ExhaustFan, policy: 'off' },
    ]);
  });

  // Losing the last sensor applies the same written policy, so it is the same kind of stretch.
  it('names the policy each no-sensor decision applied', () => {
    expect(
      findStaleSensorHolds([
        decision({ role: DeviceRole.Heater, reason: 'no-sensor' }),
        decision({
          role: DeviceRole.HeatTape,
          desired: 'on',
          reason: 'no-sensor-failsafe',
        }),
      ]),
    ).toEqual([
      { role: DeviceRole.Heater, policy: 'hold' },
      { role: DeviceRole.HeatTape, policy: 'on' },
    ]);
  });

  // A role another controller owns had no policy applied, stale or not.
  it('leaves out every decision made on fresh readings or for a role the zone does not own', () => {
    expect(
      findStaleSensorHolds([
        decision({ desired: 'on', reason: 'temp-below-setpoint' }),
        decision({ reason: 'role-not-owned' }),
      ]),
    ).toEqual([]);
  });
});

describe('planStaleSensorPeriodChanges', () => {
  it('opens a period for a role that has just gone stale', () => {
    const changes = planStaleSensorPeriodChanges(
      [],
      [{ role: DeviceRole.Heater, policy: 'hold' }],
    );
    expect(changes).toEqual({
      toClose: [],
      toOpen: [{ role: DeviceRole.Heater, policy: 'hold' }],
    });
    expect(hasStaleSensorPeriodChanges(changes)).toBe(true);
  });

  it('changes nothing while a role stays stale on the same policy', () => {
    const changes = planStaleSensorPeriodChanges(
      [OPEN_HEATER_HOLD],
      [{ role: DeviceRole.Heater, policy: 'hold' }],
    );
    expect(changes).toEqual({ toClose: [], toOpen: [] });
    expect(hasStaleSensorPeriodChanges(changes)).toBe(false);
  });

  it('closes the period once the role is no longer stale', () => {
    expect(planStaleSensorPeriodChanges([OPEN_HEATER_HOLD], [])).toEqual({
      toClose: [OPEN_HEATER_HOLD],
      toOpen: [],
    });
  });

  it('closes and reopens when the policy is edited mid-outage', () => {
    expect(
      planStaleSensorPeriodChanges(
        [OPEN_HEATER_HOLD],
        [{ role: DeviceRole.Heater, policy: 'on' }],
      ),
    ).toEqual({
      toClose: [OPEN_HEATER_HOLD],
      toOpen: [{ role: DeviceRole.Heater, policy: 'on' }],
    });
  });
});

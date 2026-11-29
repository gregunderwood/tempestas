import { findCo2Target } from './co2-target';

const BURNER_RULE = {
  kind: 'co2-burner',
  dayOffAtC: 28,
  nightOnBelowC: 3,
  co2OnPpm: 1400,
  co2OffPpm: 1500,
  onStale: 'hold',
};

function rulesWith(rules: Record<string, unknown>): unknown {
  return {
    enabledRoles: [],
    sensorPolicy: { default: { source: 'mean' } },
    rules,
    daylight: { start: '06:30', end: '18:30' },
    timezone: 'America/Vancouver',
  };
}

describe('findCo2Target', () => {
  it("takes the burner rule's CO2 on-setpoint and its own sensor source", () => {
    expect(
      findCo2Target(
        rulesWith({
          co2_generator: {
            ...BURNER_RULE,
            sensor: { source: 'node:elantris' },
          },
        }),
      ),
    ).toEqual({ targetPpm: 1400, sensorSource: 'node:elantris' });
  });

  it("reads the zone's default source when the rule names none", () => {
    expect(findCo2Target(rulesWith({ co2_generator: BURNER_RULE }))).toEqual({
      targetPpm: 1400,
      sensorSource: 'mean',
    });
  });

  it('has no target without a co2-burner rule', () => {
    expect(findCo2Target(rulesWith({}))).toEqual({
      targetPpm: null,
      sensorSource: 'mean',
    });
  });

  it('has no target, and the cautious source, when the rules do not parse', () => {
    expect(findCo2Target(null)).toEqual({
      targetPpm: null,
      sensorSource: 'min',
    });
  });
});

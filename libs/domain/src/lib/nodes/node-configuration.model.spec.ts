import {
  MAX_DEAD_MAN_S,
  MIN_DEAD_MAN_S,
  describeDeadManProblem,
  describeSensorSettingsProblem,
  findFailsafeLevel,
  findSendableDeadMan,
  isHeaderPin,
  isSameConfiguration,
} from './node-configuration.model';
import type { NodeConfigSensor } from '../hardware/mqtt-contract';

describe('findFailsafeLevel', () => {
  it('rests an active-low line high when its load is off while cut off', () => {
    expect(findFailsafeLevel(0, false)).toBe(1);
    expect(findFailsafeLevel(0, true)).toBe(0);
  });

  it('rests an active-high line low when its load is off while cut off', () => {
    expect(findFailsafeLevel(1, false)).toBe(0);
    expect(findFailsafeLevel(1, true)).toBe(1);
  });

  // A heater or a fan failing on or off is a person's choice, never a default.
  it('has no level until a person chooses', () => {
    expect(findFailsafeLevel(0, null)).toBeNull();
  });
});

describe('isHeaderPin', () => {
  it.each([
    [1, false],
    [2, true],
    [27, true],
    [28, false],
    [2.5, false],
  ])('BCM %s is on the header: %s', (pin, expected) => {
    expect(isHeaderPin(pin)).toBe(expected);
  });
});

describe('describeSensorSettingsProblem', () => {
  it.each<[NodeConfigSensor]>([
    [{ kind: 'none' }],
    [
      {
        kind: 'scd4x',
        sampleIntervalS: 5,
        temperatureOffsetC: -3.2,
        altitudeM: 600,
      },
    ],
    [
      {
        kind: 'ds18b20',
        probes: [{ rom: '28-0123456789ab', sensorId: 'pipe' }],
      },
    ],
  ])('takes %j', (sensor) => {
    expect(describeSensorSettingsProblem(sensor)).toBeNull();
  });

  it.each([
    [{ kind: 'world' }, /kind/],
    [{ kind: 'scd4x', sensorId: 'a b' }, /sensorId/],
    [{ kind: 'scd4x', sampleIntervalS: 16 }, /sampleIntervalS/],
    [{ kind: 'scd4x', sampleIntervalS: Number.NaN }, /sampleIntervalS/],
    [{ kind: 'scd4x', temperatureOffsetC: 21 }, /temperatureOffsetC/],
    [{ kind: 'scd4x', altitudeM: 600.5 }, /altitudeM/],
    [{ kind: 'ds18b20' }, /at least one probe/],
    [{ kind: 'ds18b20', probes: [{ rom: 'pipe', sensorId: 'pipe' }] }, /rom/],
    [
      { kind: 'scd4x', probes: [{ rom: '28-0123456789ab', sensorId: 'pipe' }] },
      /only read/,
    ],
    [{ kind: 'scd4x', colour: 'red' }, /unknown field: colour/],
    [{ kind: 'scd4x', sensorId: 7 }, /sensorId must be text/],
    [
      { kind: 'scd4x', sampleIntervalS: '10' },
      /sampleIntervalS must be a number/,
    ],
    [{ kind: 'ds18b20', probes: 'pipe' }, /probes must be a list/],
    [{ kind: 'ds18b20', probes: ['pipe'] }, /each probe must be an object/],
    [
      {
        kind: 'ds18b20',
        probes: [{ rom: '28-0123456789ab', sensorId: 'pipe', depth: 2 }],
      },
      /unknown field: depth/,
    ],
    [
      { kind: 'ds18b20', probes: [{ rom: '28-0123456789ab' }] },
      /rom and a sensorId/,
    ],
    [
      {
        kind: 'ds18b20',
        probes: [
          { rom: '28-0123456789ab', sensorId: 'pipe' },
          { rom: '28-0123456789ab', sensorId: 'tank' },
        ],
      },
      /repeat a rom/,
    ],
    [
      {
        kind: 'ds18b20',
        probes: [
          { rom: '28-0123456789ab', sensorId: 'pipe' },
          { rom: '28-ba9876543210', sensorId: 'pipe' },
        ],
      },
      /repeat a sensorId/,
    ],
  ])('refuses %j, as the agent would', (sensor, problem) => {
    expect(
      describeSensorSettingsProblem(
        sensor as Parameters<typeof describeSensorSettingsProblem>[0],
      ),
    ).toMatch(problem);
  });
});

describe('isSameConfiguration', () => {
  const lines = [
    { pin: 20, failsafe: 1 as const },
    { pin: 21, failsafe: 0 as const },
  ];

  it('counts settings written in another order, and lines listed in another order, as the same', () => {
    expect(
      isSameConfiguration(
        {
          sensor: { kind: 'scd4x', altitudeM: 640, sampleIntervalS: 10 },
          lines,
        },
        {
          sensor: { sampleIntervalS: 10, altitudeM: 640, kind: 'scd4x' },
          lines: [...lines].reverse(),
        },
      ),
    ).toBe(true);
  });

  it('tells apart a changed failsafe level and a changed sensor setting', () => {
    const shown = { sensor: { kind: 'scd4x' as const }, lines };
    expect(
      isSameConfiguration(shown, {
        ...shown,
        lines: [{ pin: 20, failsafe: 0 }, lines[1]],
      }),
    ).toBe(false);
    expect(
      isSameConfiguration(shown, {
        ...shown,
        sensor: { kind: 'scd4x', altitudeM: 640 },
      }),
    ).toBe(false);
  });
});

describe('describeDeadManProblem', () => {
  it.each([MIN_DEAD_MAN_S, 600, MAX_DEAD_MAN_S])('takes %s s', (deadManS) => {
    expect(describeDeadManProblem(deadManS)).toBeNull();
  });

  it.each([
    MIN_DEAD_MAN_S - 1,
    MAX_DEAD_MAN_S + 1,
    0,
    -600,
    60.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '600',
    true,
    null,
  ])('refuses %s, naming the bounds', (deadManS) => {
    expect(describeDeadManProblem(deadManS)).toMatch(/from 30 to 900/);
  });
});

describe('findSendableDeadMan', () => {
  it('sends the chosen dead-man to a node that takes one', () => {
    expect(
      findSendableDeadMan({ chosenS: 600, runningS: 30, isSettable: true }),
    ).toBe(600);
  });

  it('leaves it out for a node rolled back to an agent that would ignore it', () => {
    expect(
      findSendableDeadMan({ chosenS: 600, runningS: null, isSettable: false }),
    ).toBeNull();
  });
});

describe('isSameConfiguration with a dead-man', () => {
  const configuration = { sensor: { kind: 'none' as const }, lines: [] };

  it('tells apart two that differ only by the dead-man', () => {
    expect(
      isSameConfiguration(
        { ...configuration, deadManS: 600 },
        { ...configuration, deadManS: null },
      ),
    ).toBe(false);
  });

  it('reads an absent dead-man as none, as a page older than it sends', () => {
    expect(
      isSameConfiguration(configuration, { ...configuration, deadManS: null }),
    ).toBe(true);
  });
});

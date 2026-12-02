import {
  LineChangeKind,
  buildConfigurationRequest,
  describeLineChange,
  describeLineFailsafe,
  describeSensor,
  describeStanding,
  hasSensorChanged,
  joinNames,
  listLineChanges,
  listRunsWhileUnclaimedNames,
} from './node-configuration-view';
import {
  configurationLine,
  configurationSend,
  configurationSummary,
} from './node-configuration-fixtures';

const LIGHT = configurationLine({
  deviceId: 'light-id',
  deviceName: 'Grow Light',
  pin: 21,
  onLevel: 1,
  isOnWhenCutOff: true,
  failsafe: 1,
});

describe('the request a configuration card sends', () => {
  it('names each decided line by pin and failsafe, with the sensor shown', () => {
    const summary = configurationSummary({
      lines: [
        configurationLine(),
        { ...LIGHT, isOnWhenCutOff: null, failsafe: null },
      ],
    });

    expect(buildConfigurationRequest(summary)).toEqual({
      sensor: { kind: 'scd4x' },
      lines: [{ pin: 20, failsafe: 1 }],
    });
  });
});

describe('the line changes a send makes', () => {
  it('claims every line when the node runs nothing this server sent', () => {
    const changes = listLineChanges(configurationSummary());

    expect(changes.map((change) => change.kind)).toEqual([
      LineChangeKind.Claims,
    ]);
  });

  it('keeps, changes and releases lines against the send the node runs', () => {
    const summary = configurationSummary({
      lines: [configurationLine({ failsafe: 0, isOnWhenCutOff: true }), LIGHT],
      runningSend: configurationSend({
        lines: [
          { pin: 17, failsafe: 0 },
          { pin: 20, failsafe: 1 },
          { pin: 21, failsafe: 1 },
        ],
      }),
    });

    expect(
      listLineChanges(summary).map((change) => [change.pin, change.kind]),
    ).toEqual([
      [17, LineChangeKind.Releases],
      [20, LineChangeKind.Changes],
      [21, LineChangeKind.Keeps],
    ]);
  });

  it('says what each change does to the pin while cut off', () => {
    const summary = configurationSummary({
      lines: [configurationLine({ failsafe: 0, isOnWhenCutOff: true })],
      runningSend: configurationSend({
        lines: [
          { pin: 17, failsafe: 0 },
          { pin: 20, failsafe: 1 },
        ],
      }),
    });

    expect(listLineChanges(summary).map(describeLineChange)).toEqual([
      'Releases pin 17, which no device names now.',
      'Changes pin 20 (Exhaust Fan): on while cut off, held low, instead of held high.',
    ]);
  });

  it('describes a new claim with its load and level', () => {
    const [claim] = listLineChanges(configurationSummary());

    expect(describeLineChange(claim)).toBe(
      'Claims pin 20 (Exhaust Fan): off while cut off, held high.',
    );
  });
});

describe('whether a send changes the sensor', () => {
  it('counts the sensor as set when the node runs nothing this server sent', () => {
    expect(hasSensorChanged(configurationSummary())).toBe(true);
  });

  it('ignores the order its settings were written in', () => {
    const summary = configurationSummary({
      sensor: { kind: 'scd4x', altitudeM: 640, sampleIntervalS: 10 },
      runningSend: configurationSend({
        sensor: { sampleIntervalS: 10, kind: 'scd4x', altitudeM: 640 },
      }),
    });

    expect(hasSensorChanged(summary)).toBe(false);
  });
});

describe('the words on a configuration card', () => {
  it('describes a sensor with only the settings it has', () => {
    expect(describeSensor({ kind: 'none' })).toBe('No sensor');
    expect(
      describeSensor({ kind: 'scd4x', sampleIntervalS: 10, altitudeM: 640 }),
    ).toBe('SCD4x: every 10 s, altitude 640 m');
    expect(
      describeSensor({
        kind: 'ds18b20',
        probes: [{ rom: '28-0123456789ab', sensorId: 'floor' }],
      }),
    ).toBe('DS18B20 probes: floor on 28-0123456789ab');
  });

  it('says a line with no cut-off choice has none', () => {
    expect(
      describeLineFailsafe(
        configurationLine({ isOnWhenCutOff: null, failsafe: null }),
      ),
    ).toBe('cut-off choice not made');
  });

  it('names the active-low loads on pins that rest low at power-on', () => {
    const pulledUp = configurationLine({
      deviceId: 'pump-id',
      deviceName: 'Pump',
      pin: 8,
    });
    expect(
      listRunsWhileUnclaimedNames(
        configurationSummary({ lines: [pulledUp, configurationLine(), LIGHT] }),
      ),
    ).toEqual(['Exhaust Fan']);
  });

  it('joins names the way a sentence does', () => {
    expect(joinNames(['Fan'])).toBe('Fan');
    expect(joinNames(['Fan', 'Heater', 'Light'])).toBe('Fan, Heater and Light');
  });

  it.each([
    [{ takesConfig: false }, 'Set on the node itself'],
    [
      {
        runningRevision: 2,
        runningSend: configurationSend({ revision: 2 }),
        isUpToDate: true,
      },
      'Runs revision 2, up to date',
    ],
    [
      { runningRevision: 2, runningSend: configurationSend({ revision: 2 }) },
      'Runs revision 2; changed since',
    ],
    [{ runningRevision: 2 }, 'Runs revision 2, not one this server sent'],
    [{}, 'Runs no settings from this server'],
  ])('says where the node stands: %o', (overrides, standing) => {
    expect(describeStanding(configurationSummary(overrides))).toBe(standing);
  });
});

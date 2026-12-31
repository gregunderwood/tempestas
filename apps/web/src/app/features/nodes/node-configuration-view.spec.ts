import type { Device } from '@tempestas/domain';
import {
  LineChangeKind,
  buildConfigurationRequest,
  describeLineChange,
  describeLineFailsafe,
  describePolarity,
  describeRulesOffHolds,
  findRulesOffHolds,
  describeRunsWhileUnclaimed,
  describeSensor,
  describeStanding,
  hasSensorChanged,
  joinNames,
  listLineChanges,
  listRunsWhileUnclaimedNames,
  runsSettingsFromElsewhere,
} from './node-configuration-view';
import {
  boardReport,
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
      deadManS: null,
      boardSettings: null,
    });
  });
});

describe('the line changes a send makes', () => {
  it('claims every line when the node runs nothing this server sent', () => {
    const changes = listLineChanges(configurationSummary(), []);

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
      listLineChanges(summary, []).map((change) => [change.pin, change.kind]),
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

    expect(listLineChanges(summary, []).map(describeLineChange)).toEqual([
      'Releases BCM 17, which no device names now. The restart leaves it held low, its old cut-off level, until the board restarts, then low, with nothing left to switch it.',
      'Changes BCM 20 (Exhaust Fan): on while cut off, held low, instead of held high, which the restart holds it at briefly first.',
    ]);
  });

  it('describes a new claim with its load and level', () => {
    const [claim] = listLineChanges(configurationSummary(), []);

    expect(describeLineChange(claim)).toBe(
      'Claims BCM 20 (Exhaust Fan): off while cut off, held high.',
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

  it('names each load whose pin rests at its on level from power-on', () => {
    const activeLowPulledUp = configurationLine({
      deviceId: 'pump-id',
      deviceName: 'Pump',
      pin: 8,
    });
    const activeHighPulledUp = configurationLine({
      deviceId: 'heater-id',
      deviceName: 'Heater',
      pin: 5,
      onLevel: 1,
    });
    expect(
      listRunsWhileUnclaimedNames(
        configurationSummary({
          lines: [
            activeHighPulledUp,
            activeLowPulledUp,
            configurationLine(),
            LIGHT,
          ],
        }),
        null,
      ),
    ).toEqual(['Heater', 'Exhaust Fan']);
  });

  it('leaves out a load the firmware already holds off while the Pi boots', () => {
    const heldFromPowerOn = boardReport({
      bootLevels: [{ pin: 20, level: 1 }],
      nextBootLevels: [{ pin: 20, level: 1 }],
    });

    expect(
      listRunsWhileUnclaimedNames(configurationSummary(), heldFromPowerOn),
    ).toEqual([]);
    expect(
      listRunsWhileUnclaimedNames(configurationSummary(), boardReport()),
    ).toEqual(['Exhaust Fan']);
  });

  it('sends the board settings it showed, and none for a node that takes none', () => {
    const boardSettings = { isI2cOn: false, oneWirePin: 17 };
    expect(
      buildConfigurationRequest(configurationSummary({ boardSettings }))
        .boardSettings,
    ).toEqual(boardSettings);
    expect(buildConfigurationRequest(configurationSummary())).toHaveProperty(
      'boardSettings',
      null,
    );
  });

  it('says how a load runs while unclaimed, and who stays at failsafe with rules off', () => {
    expect(describeRunsWhileUnclaimed(['Fan'])).toBe(
      'Fan runs from power-on until the agent claims its pin: the pin rests at its on level until then, unless a firmware gpio= line or an external pull holds it off.',
    );
    expect(describeRunsWhileUnclaimed(['Fan', 'Heater'])).toBe(
      'Fan and Heater run from power-on until the agent claims their pins: each pin rests at its on level until then, unless a firmware gpio= line or an external pull holds it off.',
    );
    expect(describeRulesOffHolds({ leftOn: [], leftOff: [] })).toBe(
      'A device with rules off is left at its cut-off state until switched.',
    );
    expect(
      describeRulesOffHolds({ leftOn: ['Heater'], leftOff: ['Fan', 'Light'] }),
    ).toBe(
      'Heater has rules off, so the restart leaves it on until switched. Fan and Light have rules off, so the restart leaves them off until switched.',
    );
  });

  it('sorts the rules-off devices by the state the restart leaves them in', () => {
    const heater = configurationLine({
      deviceId: 'heater-id',
      deviceName: 'Heater',
      pin: 5,
      isOnWhenCutOff: true,
      failsafe: 0,
    });
    const devices = [
      { id: 'fan-id', rulesEnabled: false },
      { id: 'heater-id', rulesEnabled: false },
      { id: 'light-id', rulesEnabled: true },
    ] as Device[];

    expect(
      findRulesOffHolds(
        configurationSummary({ lines: [configurationLine(), heater, LIGHT] }),
        devices,
      ),
    ).toEqual({ leftOn: ['Heater'], leftOff: ['Exhaust Fan'] });
  });

  it('names a line by its polarity', () => {
    expect(describePolarity(configurationLine())).toBe('active-low');
    expect(describePolarity(LIGHT)).toBe('active-high');
  });

  it('knows when the node runs settings this server did not send', () => {
    expect(
      runsSettingsFromElsewhere(
        configurationSummary({ runningRevision: 3 }),
        [],
      ),
    ).toBe(true);
    expect(runsSettingsFromElsewhere(configurationSummary(), [])).toBe(false);
    expect(
      runsSettingsFromElsewhere(
        configurationSummary({
          runningRevision: 1,
          runningSend: configurationSend(),
        }),
        [20],
      ),
    ).toBe(false);
    expect(runsSettingsFromElsewhere(configurationSummary(), [20])).toBe(true);
  });

  it('compares with the pins a node on its fallback still holds, at levels not known here', () => {
    const summary = configurationSummary({
      settingsProblem: 'could not start the saved settings sensor',
    });

    expect(listLineChanges(summary, [17, 20]).map(describeLineChange)).toEqual([
      'Releases BCM 17, which no device names now. The restart leaves it held at its old cut-off level, which is not known here, until the board restarts, then low, with nothing left to switch it.',
      'Claims BCM 20 (Exhaust Fan) again: off while cut off, held high; the level it is held at now is not known here.',
    ]);
  });

  it('joins names the way a sentence does', () => {
    expect(joinNames(['Fan'])).toBe('Fan');
    expect(joinNames(['Fan', 'Heater', 'Light'])).toBe('Fan, Heater and Light');
  });

  it.each([
    [{ takesConfig: false }, 'Set on the agent itself'],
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

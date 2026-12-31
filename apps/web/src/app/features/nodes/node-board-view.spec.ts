import {
  BoardBus,
  NodeKind,
  type NodeConfigurationLine,
} from '@tempestas/domain';
import {
  boardReport,
  configurableNode,
  configurationLine,
  configurationSend,
  configurationSummary,
} from './node-configuration-fixtures';
import {
  describeI2c,
  describeMissingBus,
  describeOneWire,
  describeRebootRisks,
  explainFixedSettings,
  explainMissingBoard,
  listBoardChanges,
  listBootLevels,
  listProbes,
  listStrandedLevelDifferences,
} from './node-board-view';

const ONE_WIRE_ON_17 = { isI2cOn: false, oneWirePin: 17 };
const FAN_HELD_HIGH = { pin: 20, level: 1 } as const;

describe('why a node shows no board', () => {
  it('tells a node that is no Pi from a Pi with an older agent', () => {
    expect(
      explainMissingBoard(configurableNode({}, { kind: NodeKind.Esp32 })),
    ).toContain('are for a Raspberry Pi');
    expect(
      explainMissingBoard(configurableNode({}, { kind: NodeKind.RaspberryPi })),
    ).toContain('does not say what its board has on');
  });

  it('says where the settings of a Pi with no helper are changed', () => {
    expect(
      explainFixedSettings(boardReport({ takesSettings: false })),
    ).toContain('changed on the agent itself');
    expect(explainFixedSettings(boardReport())).toBeNull();
  });
});

describe('boot levels a node can no longer change', () => {
  const differencesFor = (lines: NodeConfigurationLine[]) =>
    listStrandedLevelDifferences(
      configurationSummary({ strandedBootLevels: [FAN_HELD_HIGH], lines }),
    );

  it('names nothing while each line still has the level it was given', () => {
    expect(differencesFor([configurationLine()])).toEqual([]);
  });

  it('names a line whose cut-off choice has changed since', () => {
    expect(
      differencesFor([
        configurationLine({ isOnWhenCutOff: true, failsafe: 0 }),
      ]),
    ).toEqual([
      'Exhaust Fan (BCM 20): held high at every boot, not low, its cut-off level.',
    ]);
    expect(
      differencesFor([
        configurationLine({ isOnWhenCutOff: null, failsafe: null }),
      ]),
    ).toEqual([
      'Exhaust Fan (BCM 20): held high at every boot, and its cut-off choice is not made.',
    ]);
  });

  it('names both pins of a line that moved', () => {
    expect(differencesFor([configurationLine({ pin: 21 })])).toEqual([
      'Exhaust Fan (BCM 21): nothing holds it while the Pi boots.',
      'BCM 20: still held high at every boot, though no device here uses it now.',
    ]);
  });

  it('names the pin of a line that was removed', () => {
    expect(differencesFor([])).toEqual([
      'BCM 20: still held high at every boot, though no device here uses it now.',
    ]);
  });

  it('names nothing on a node that never had board settings', () => {
    expect(listStrandedLevelDifferences(configurationSummary())).toEqual([]);
  });
});

describe('the buses', () => {
  it('says what is on, and what a chosen change still waits for', () => {
    const chosen = configurationSummary({ boardSettings: ONE_WIRE_ON_17 });
    const sent = configurationSummary({
      boardSettings: ONE_WIRE_ON_17,
      runningSend: configurationSend({ boardSettings: ONE_WIRE_ON_17 }),
    });

    expect(describeOneWire(boardReport(), configurationSummary())).toBe('Off');
    expect(describeOneWire(boardReport(), chosen)).toBe(
      'Off now; on, BCM 17 once sent and rebooted',
    );
    expect(describeOneWire(boardReport(), sent)).toBe(
      'Off now; on, BCM 17 after a reboot',
    );
    expect(describeOneWire(boardReport({ oneWirePin: 17 }), sent)).toBe(
      'On, BCM 17',
    );
    expect(describeI2c(boardReport({ isI2cOn: true }), chosen)).toBe(
      'On now; off once sent and rebooted',
    );
  });

  it('does not promise a change its helper refused', () => {
    const sent = configurationSummary({
      boardSettings: ONE_WIRE_ON_17,
      runningSend: configurationSend({ boardSettings: ONE_WIRE_ON_17 }),
    });

    expect(
      describeOneWire(boardReport({ problem: 'config.txt is damaged' }), sent),
    ).toBe('Off now; on, BCM 17 once its boot settings can be written');
  });

  it('says a bus was set by hand, whatever is chosen here', () => {
    const board = boardReport({
      isI2cOn: true,
      isI2cSetByHand: true,
      oneWirePin: 4,
      oneWirePinSetByHand: 4,
    });

    expect(describeI2c(board, configurationSummary())).toBe(
      'On, set by hand in config.txt',
    );
    expect(describeOneWire(board, configurationSummary())).toBe(
      'On, BCM 4, set by hand in config.txt',
    );
  });

  it('names a bus that did not start', () => {
    expect(describeMissingBus(BoardBus.OneWire)).toContain('1-wire');
    expect(describeMissingBus(BoardBus.I2c)).toContain('I2C');
  });
});

describe('the boot levels', () => {
  const lines = [configurationLine()];

  it.each([
    [{}, 'not set, so nothing holds it while the Pi boots', false],
    [
      { nextBootLevels: [FAN_HELD_HIGH] },
      'held high while the Pi boots, from the next reboot',
      false,
    ],
    [
      { bootLevels: [FAN_HELD_HIGH], nextBootLevels: [FAN_HELD_HIGH] },
      'held high while the Pi boots',
      true,
    ],
    [
      {
        bootLevels: [{ pin: 20, level: 0 as const }],
        nextBootLevels: [{ pin: 20, level: 0 as const }],
      },
      'not held high while the Pi boots, but at the other level',
      false,
    ],
  ])('reads %o', (levels, description, isInPlace) => {
    expect(listBootLevels(boardReport(levels), lines)).toEqual([
      { pin: 20, deviceName: 'Exhaust Fan', description, isInPlace },
    ]);
  });

  it('names each load a reboot would leave unheld, or hold for the first time', () => {
    const heater = configurationLine({
      deviceId: 'heater-id',
      deviceName: 'Heater',
      pin: 5,
      failsafe: 1,
    });
    const board = boardReport({ nextBootLevels: [FAN_HELD_HIGH] });

    const risks = describeRebootRisks(board, [heater, ...lines]);

    expect(risks).toHaveLength(2);
    expect(risks[0]).toContain('Heater (BCM 5)');
    expect(risks[0]).toContain('nothing holds it');
    expect(risks[1]).toContain('Exhaust Fan (BCM 20)');
    expect(risks[1]).toContain('this reboot brings it in');
  });
});

describe('what a send changes in the boot file', () => {
  it('lists the buses, the levels it adds and the ones it drops', () => {
    const board = boardReport({
      nextBootLevels: [
        { pin: 26, level: 1 },
        { pin: 5, level: 0 },
      ],
    });

    expect(
      listBoardChanges(
        configurationSummary({ boardSettings: ONE_WIRE_ON_17 }),
        board,
      ),
    ).toEqual([
      'Turns 1-wire on from the next reboot, on BCM 17.',
      expect.stringContaining('Writes cut-off levels'),
      expect.stringMatching(/Drops BCM 26.*active-low relay/),
      expect.stringMatching(/Drops BCM 5.*active-high relay/),
    ]);
  });

  it('lists nothing for a node that takes none, or has them all', () => {
    expect(listBoardChanges(configurationSummary(), null)).toEqual([]);
    expect(
      listBoardChanges(
        configurationSummary({
          boardSettings: ONE_WIRE_ON_17,
          runningSend: configurationSend({ boardSettings: ONE_WIRE_ON_17 }),
        }),
        boardReport({ nextBootLevels: [FAN_HELD_HIGH] }),
      ),
    ).toEqual([]);
  });

  it('does not say it drops a level set by hand, which no send takes out', () => {
    expect(
      listBoardChanges(
        configurationSummary({
          boardSettings: ONE_WIRE_ON_17,
          runningSend: configurationSend({ boardSettings: ONE_WIRE_ON_17 }),
        }),
        boardReport({
          nextBootLevels: [{ pin: 12, level: 1 }, FAN_HELD_HIGH],
          bootLevelPinsSetByHand: [12],
        }),
      ),
    ).toEqual([]);
  });

  it('says when it turns a bus off', () => {
    expect(
      listBoardChanges(
        configurationSummary({
          lines: [],
          boardSettings: { isI2cOn: false, oneWirePin: null },
          runningSend: configurationSend({
            boardSettings: { isI2cOn: true, oneWirePin: 17 },
          }),
        }),
        boardReport(),
      ),
    ).toEqual([
      'Turns I2C off from the next reboot.',
      'Turns 1-wire off from the next reboot.',
    ]);
  });
});

describe('the probes', () => {
  it('names the found ones, and keeps a named one that is missing', () => {
    const board = boardReport({
      probes: [{ rom: '28-0316a279d1ff', temperatureC: 4.31 }],
    });

    expect(
      listProbes(board, {
        kind: 'ds18b20',
        probes: [
          { rom: '28-0316a279d1ff', sensorId: 'pipe' },
          { rom: '28-0316a279e0a4', sensorId: 'tank' },
        ],
      }),
    ).toEqual([
      {
        rom: '28-0316a279d1ff',
        temperatureC: 4.31,
        sensorId: 'pipe',
        isMissing: false,
      },
      {
        rom: '28-0316a279e0a4',
        temperatureC: null,
        sensorId: 'tank',
        isMissing: true,
      },
    ]);
  });
});

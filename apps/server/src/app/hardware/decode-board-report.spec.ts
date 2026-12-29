import { BoardBus } from '@tempestas/domain';
import { decodeBoardReport } from './decode-board-report';

describe('decodeBoardReport', () => {
  it.each([[undefined], [null], ['a Pi'], [[]]])(
    'reads %j as no board',
    (raw) => {
      expect(decodeBoardReport(raw)).toBeNull();
    },
  );

  it('takes an empty report as a board that can do nothing', () => {
    expect(decodeBoardReport({})).toMatchObject({
      model: null,
      takesSettings: false,
      takesReboot: false,
      headerPins: [],
      bootLevelPinsSetByHand: [],
      probes: [],
    });
  });

  it('leaves out each part it cannot read, and keeps the rest', () => {
    const report = decodeBoardReport({
      model: 'Raspberry Pi Zero W Rev 1.1',
      takesSettings: 'yes',
      headerPins: [2, 'three', -1, 4],
      bootLevels: [{ pin: 5, level: 1 }, { pin: 6, level: 2 }, 7],
      bootLevelPinsSetByHand: [12, 'five', -1],
      missingBuses: ['one-wire', 'can'],
      probes: [
        { rom: '28-0316a279d1ff', temperatureC: 4.3 },
        { rom: '28-0316a279d1aa', temperatureC: 'warm' },
        { temperatureC: 3 },
      ],
      rebootAnswer: { id: 'reboot-1' },
    });

    expect(report).toMatchObject({
      model: 'Raspberry Pi Zero W Rev 1.1',
      takesSettings: false,
      headerPins: [2, 4],
      bootLevels: [{ pin: 5, level: 1 }],
      bootLevelPinsSetByHand: [12],
      missingBuses: [BoardBus.OneWire],
      probes: [
        { rom: '28-0316a279d1ff', temperatureC: 4.3 },
        { rom: '28-0316a279d1aa', temperatureC: null },
      ],
    });
    expect(report).not.toHaveProperty('rebootAnswer');
  });
});

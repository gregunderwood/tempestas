import {
  BoardBus,
  describeBoardSettingsProblem,
  findBusOnPin,
  isSameBoardSettings,
  type BoardReport,
} from './board-settings.model';

const HEADER_PINS = [2, 3, 4, 17];

describe('findBusOnPin', () => {
  it.each([
    ['chosen I2C', 3, { isI2cOn: true, oneWirePin: null }, null, BoardBus.I2c],
    [
      'chosen 1-wire',
      17,
      { isI2cOn: false, oneWirePin: 17 },
      null,
      BoardBus.OneWire,
    ],
    [
      '1-wire set by hand',
      4,
      null,
      { oneWirePinSetByHand: 4 },
      BoardBus.OneWire,
    ],
    ['1-wire still running', 4, null, { oneWirePin: 4 }, BoardBus.OneWire],
    ['I2C still running', 2, null, { isI2cOn: true }, BoardBus.I2c],
    ['a free pin', 17, { isI2cOn: true, oneWirePin: 4 }, null, null],
    ['nothing known', 4, null, null, null],
  ])('knows %s', (_case, pin, settings, board, bus) => {
    expect(findBusOnPin(pin, settings, board as BoardReport | null)).toBe(bus);
  });
});

describe('describeBoardSettingsProblem', () => {
  it('takes I2C with 1-wire on another header pin', () => {
    expect(
      describeBoardSettingsProblem(
        { isI2cOn: true, oneWirePin: 17 },
        HEADER_PINS,
      ),
    ).toBeNull();
  });

  it('refuses 1-wire on an I2C pin only while I2C is on', () => {
    const describeOnPin3 = (isI2cOn: boolean) =>
      describeBoardSettingsProblem({ isI2cOn, oneWirePin: 3 }, HEADER_PINS);

    expect(describeOnPin3(true)).toMatch(/BCM 3 carries I2C/);
    expect(describeOnPin3(false)).toBeNull();
  });

  it("refuses a pin this board's header does not have", () => {
    expect(
      describeBoardSettingsProblem(
        { isI2cOn: false, oneWirePin: 21 },
        HEADER_PINS,
      ),
    ).toMatch(/oneWirePin 21 is not a GPIO on this board's header/);
  });
});

describe('isSameBoardSettings', () => {
  it('holds an absent choice different from both buses off', () => {
    const bothOff = { isI2cOn: false, oneWirePin: null };
    expect(isSameBoardSettings(undefined, null)).toBe(true);
    expect(isSameBoardSettings(undefined, bothOff)).toBe(false);
    expect(isSameBoardSettings(bothOff, { ...bothOff })).toBe(true);
  });
});

import {
  BUS_NAMES,
  BoardBus,
  findBusOnPin,
  type BoardReport,
  type BoardSettings,
  type Device,
} from '@tempestas/domain';

export interface OneWirePinChoice {
  pin: number;
  usedBy: string | null;
}

/** Every pin this board has, with what already holds it named rather than left out. */
export function listOneWirePinChoices(
  board: BoardReport,
  settings: BoardSettings,
  devicesOnNode: readonly Device[],
): OneWirePinChoice[] {
  return board.headerPins.map((pin) => ({
    pin,
    usedBy:
      devicesOnNode.find((device) => device.gpio === pin)?.name ??
      (findBusOnPin(pin, settings, board) === BoardBus.I2c
        ? BUS_NAMES[BoardBus.I2c]
        : null),
  }));
}

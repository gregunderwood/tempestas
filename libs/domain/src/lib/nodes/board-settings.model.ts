import type { GpioLevel } from '../devices/device.model';

/** What a person chose for a Linux board's header. A change needs a reboot before it is in force. */
export interface BoardSettings {
  isI2cOn: boolean;
  /** The BCM pin that carries 1-wire; null for off. */
  oneWirePin: number | null;
}

export const NO_BOARD_SETTINGS: BoardSettings = {
  isI2cOn: false,
  oneWirePin: null,
};

export enum BoardBus {
  I2c = 'i2c',
  OneWire = 'one-wire',
}

export const BUS_NAMES: Record<BoardBus, string> = {
  [BoardBus.I2c]: 'I2C',
  [BoardBus.OneWire]: '1-wire',
};

export const I2C_PINS: readonly number[] = [2, 3];

export interface BootLevel {
  pin: number;
  level: GpioLevel;
}

/** A DS18B20 on the node's 1-wire bus, named or not. */
export interface FoundProbe {
  rom: string;
  /** Null when it could not be read, or has only just been named. */
  temperatureC: number | null;
}

/** The node's answer to one `reboot`, still named after the reboot it accepted. */
export interface RebootAnswer {
  id: string;
  accepted: boolean;
  reason?: string;
}

/** The boot the page showed, so a stale page never restarts a board that has already come back. */
export interface NodeRebootRequest {
  hostBootId: string | null;
}

/** Added in contract 1.8: what a Linux node's board is and has on, reported in its hello. */
export interface BoardReport {
  model: string | null;
  headerChip: string | null;
  /** The BCM pins this board's header has. */
  headerPins: number[];
  /** The node can write board settings from the leader into its boot file. */
  takesSettings: boolean;
  takesReboot: boolean;
  /** The kernel's id for this boot, so a reboot shows where an agent's restart does not. */
  hostBootId: string | null;
  isI2cOn: boolean;
  /** The pin of the 1-wire bus that is running; null for none. */
  oneWirePin: number | null;
  /** Set in config.txt by hand, which tempestas never changes. */
  isI2cSetByHand: boolean;
  oneWirePinSetByHand: number | null;
  /** Levels the firmware held lines at when this boot began. */
  bootLevels: BootLevel[];
  /** Levels the boot file names for the next boot. */
  nextBootLevels: BootLevel[];
  /** The pins of those levels that config.txt sets by hand, which no send adds or drops. */
  bootLevelPinsSetByHand: number[];
  isRebootNeeded: boolean;
  /** Buses the boot file turns on that are not there. */
  missingBuses: BoardBus[];
  /** The helper still has the last configuration to write. */
  isWriting: boolean;
  /** Why the boot file was not written, or cannot be. */
  problem?: string;
  probes: FoundProbe[];
  rebootAnswer?: RebootAnswer;
}

export enum NodeRebootOutcome {
  Ordered = 'ordered',
  Rebooted = 'rebooted',
  Refused = 'refused',
  NoAnswer = 'no-answer',
}

export interface OrderedReboot {
  id: string;
  orderedAt: string;
  outcome: NodeRebootOutcome;
  reason: string | null;
}

/** Which bus holds a pin: one a person chose, one set by hand, or one that is still running. */
export function findBusOnPin(
  pin: number,
  settings: BoardSettings | null,
  board: BoardReport | null,
): BoardBus | null {
  const isI2cHeld =
    settings?.isI2cOn || board?.isI2cSetByHand || board?.isI2cOn || false;
  if (isI2cHeld && I2C_PINS.includes(pin)) return BoardBus.I2c;
  const oneWirePins = [
    settings?.oneWirePin,
    board?.oneWirePinSetByHand,
    board?.oneWirePin,
  ];
  return oneWirePins.includes(pin) ? BoardBus.OneWire : null;
}

export function isSameBoardSettings(
  first: BoardSettings | null | undefined,
  second: BoardSettings | null | undefined,
): boolean {
  if (!first || !second) return !first && !second;
  return (
    first.isI2cOn === second.isI2cOn && first.oneWirePin === second.oneWirePin
  );
}

const BOARD_SETTINGS_FIELDS = ['isI2cOn', 'oneWirePin'];

/** The body arrives as JSON, so its types are checked here too. */
export function describeBoardSettingsProblem(
  settings: BoardSettings,
  headerPins: readonly number[],
): string | null {
  const unknownField = Object.keys(settings).find(
    (field) => !BOARD_SETTINGS_FIELDS.includes(field),
  );
  if (unknownField)
    return `boardSettings has an unknown field: ${unknownField}`;
  if (typeof settings.isI2cOn !== 'boolean') {
    return 'isI2cOn must be true or false';
  }
  const pin = settings.oneWirePin;
  if (pin === null) return null;
  if (!headerPins.includes(pin)) {
    return `oneWirePin ${JSON.stringify(pin)} is not a GPIO on this board's header`;
  }
  if (settings.isI2cOn && I2C_PINS.includes(pin)) {
    return `BCM ${pin} carries I2C, so it cannot carry 1-wire too`;
  }
  return null;
}

import type { BoardReport } from '@tempestas/domain';

const HEADER_PINS = Array.from({ length: 26 }, (_, index) => index + 2);

export function buildBoardReport(
  overrides: Partial<BoardReport> = {},
): BoardReport {
  return {
    model: 'Raspberry Pi 5 Model B Rev 1.0',
    headerChip: 'pinctrl-rp1',
    headerPins: HEADER_PINS,
    takesSettings: true,
    takesReboot: true,
    hostBootId: 'host-boot-1',
    isI2cOn: false,
    oneWirePin: null,
    isI2cSetByHand: false,
    oneWirePinSetByHand: null,
    bootLevels: [],
    nextBootLevels: [],
    bootLevelPinsSetByHand: [],
    isRebootNeeded: false,
    missingBuses: [],
    isWriting: false,
    probes: [],
    ...overrides,
  };
}

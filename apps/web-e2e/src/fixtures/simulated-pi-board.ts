import {
  DEFAULT_DEAD_MAN_S,
  HIGHEST_HEADER_PIN,
  LOWEST_HEADER_PIN,
  NodeConfigurationOutcome,
  type BoardReport,
  type Node,
  type NodeConfigurationLine,
  type NodeConfigurationSend,
  type NodeConfigurationSummary,
} from '@tempestas/domain';
import { buildNode } from './greenhouse';

export const BOARD_NODE_SLUG = 'sim-pi';
export const HELPER_REFUSAL =
  'config.txt has "gpio=5=op,dl", set by hand, which disagrees: it holds BCM 5 low while the Pi boots, and its cut-off level is high';

const LINES: NodeConfigurationLine[] = [
  {
    deviceId: 'heater',
    deviceName: 'Heater',
    pin: 5,
    onLevel: 0,
    isOnWhenCutOff: false,
    failsafe: 1,
  },
  {
    deviceId: 'exhaust-fan',
    deviceName: 'Exhaust fan',
    pin: 6,
    onLevel: 1,
    isOnWhenCutOff: true,
    failsafe: 1,
  },
];
const HEATER_HELD_OFF = { pin: 5, level: 1 } as const;
const HEATER_HELD_LOW_BY_HAND = { pin: 5, level: 0 } as const;
const FAN_HELD_ON = { pin: 6, level: 1 } as const;
const BOARD_SETTINGS = { isI2cOn: false, oneWirePin: 17 };

function buildAcceptedSend(now: Date): NodeConfigurationSend {
  return {
    id: 'send-4',
    revision: 4,
    sensor: { kind: 'none' },
    lines: LINES.map(({ pin }) => ({ pin, failsafe: 1 })),
    deadManS: null,
    boardSettings: BOARD_SETTINGS,
    outcome: NodeConfigurationOutcome.Accepted,
    reason: null,
    refusedPins: [],
    sentAt: now.toISOString(),
    answeredAt: now.toISOString(),
  };
}

function buildSentConfiguration(now: Date): NodeConfigurationSummary {
  const send = buildAcceptedSend(now);
  return {
    takesConfig: true,
    runningRevision: send.revision,
    settingsProblem: null,
    sensor: send.sensor,
    lines: LINES,
    deadMan: { chosenS: null, runningS: DEFAULT_DEAD_MAN_S, isSettable: true },
    boardSettings: BOARD_SETTINGS,
    strandedBootLevels: [],
    cannotSendBecause: null,
    lastSend: send,
    runningSend: send,
    isUpToDate: true,
  };
}

function buildBoard(overrides: Partial<BoardReport>): BoardReport {
  return {
    model: 'Raspberry Pi Zero W Rev 1.1',
    headerChip: 'pinctrl-bcm2835',
    headerPins: Array.from(
      { length: HIGHEST_HEADER_PIN - LOWEST_HEADER_PIN + 1 },
      (_unused, index) => LOWEST_HEADER_PIN + index,
    ),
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

function buildNodeWithBoard(now: Date, board: Partial<BoardReport>): Node {
  return {
    ...buildNode(),
    id: `node-${BOARD_NODE_SLUG}`,
    slug: BOARD_NODE_SLUG,
    displayName: BOARD_NODE_SLUG,
    configuration: buildSentConfiguration(now),
    capabilities: {
      contractVersion: 1,
      sensors: [],
      gpio: { pins: [5, 6], supportsReadback: true },
      hasRtc: false,
    },
    board: buildBoard(board),
  };
}

// The heater joined after the last reboot, so only the fan's level was there when this boot began.
export function buildNodeNeedingReboot(now: Date): Node {
  return buildNodeWithBoard(now, {
    isRebootNeeded: true,
    bootLevels: [FAN_HELD_ON],
    nextBootLevels: [HEATER_HELD_OFF, FAN_HELD_ON],
  });
}

export function buildNodeWhoseHelperRefused(now: Date): Node {
  return buildNodeWithBoard(now, {
    problem: HELPER_REFUSAL,
    bootLevels: [HEATER_HELD_LOW_BY_HAND, FAN_HELD_ON],
    nextBootLevels: [HEATER_HELD_LOW_BY_HAND, FAN_HELD_ON],
    bootLevelPinsSetByHand: [HEATER_HELD_LOW_BY_HAND.pin],
  });
}

import {
  HIGHEST_HEADER_PIN,
  LOWEST_HEADER_PIN,
  NO_CONFIGURATION_SUMMARY,
  NodeConfigurationOutcome,
  NodeStatus,
  type BoardReport,
  type Node,
  type NodeConfigurationLine,
  type NodeConfigurationSend,
  type NodeConfigurationSummary,
} from '@tempestas/domain';

export function configurationLine(
  overrides: Partial<NodeConfigurationLine> = {},
): NodeConfigurationLine {
  return {
    deviceId: 'fan-id',
    deviceName: 'Exhaust Fan',
    pin: 20,
    onLevel: 0,
    isOnWhenCutOff: false,
    failsafe: 1,
    ...overrides,
  };
}

export function configurationSend(
  overrides: Partial<NodeConfigurationSend> = {},
): NodeConfigurationSend {
  return {
    id: 'send-1',
    revision: 1,
    sensor: { kind: 'scd4x' },
    lines: [{ pin: 20, failsafe: 1 }],
    deadManS: null,
    boardSettings: null,
    outcome: NodeConfigurationOutcome.Accepted,
    reason: null,
    refusedPins: [],
    sentAt: '2026-12-01T12:00:00Z',
    answeredAt: '2026-12-01T12:00:02Z',
    ...overrides,
  };
}

export function configurationSummary(
  overrides: Partial<NodeConfigurationSummary> = {},
): NodeConfigurationSummary {
  return {
    ...NO_CONFIGURATION_SUMMARY,
    takesConfig: true,
    sensor: { kind: 'scd4x' },
    lines: [configurationLine()],
    deadMan: { chosenS: null, runningS: 30, isSettable: true },
    ...overrides,
  };
}

export function configurableNode(
  configuration: Partial<NodeConfigurationSummary> = {},
  overrides: Partial<Node> = {},
): Node {
  return {
    id: 'taldain-id',
    slug: 'taldain',
    displayName: 'Greenhouse',
    status: NodeStatus.Admitted,
    online: true,
    configuration: configurationSummary(configuration),
    capabilities: {},
    board: null,
    lastReboot: null,
    ...overrides,
  } as unknown as Node;
}

export function boardReport(overrides: Partial<BoardReport> = {}): BoardReport {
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

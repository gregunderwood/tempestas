import {
  NO_CONFIGURATION_SUMMARY,
  NodeConfigurationOutcome,
  NodeStatus,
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
    ...overrides,
  } as unknown as Node;
}

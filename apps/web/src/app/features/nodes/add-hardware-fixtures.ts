import {
  BoxKind,
  WaitingBoxState,
  type BoxKindOffer,
  type WaitingBox,
} from '@tempestas/domain';

export const WEB_APP_REASON = 'A web app cannot be set up from here.';
export const PICO_REASON = 'A Pico cannot run the join command.';
export const NOT_SERVED_REASON = 'The mirror does not serve the join command.';

export function kindOffers(
  agentUnavailableReason: string | null = null,
): BoxKindOffer[] {
  return [
    {
      kind: BoxKind.Agent,
      label: 'Linux agent',
      unavailableReason: agentUnavailableReason,
    },
    {
      kind: BoxKind.AgentAndWebApp,
      label: 'Agent and web app',
      unavailableReason: WEB_APP_REASON,
    },
    { kind: BoxKind.Pico, label: 'Pico', unavailableReason: PICO_REASON },
  ];
}

export function waitingBox(overrides: Partial<WaitingBox> = {}): WaitingBox {
  return {
    id: 'bench-box-id',
    name: 'bench-box',
    kind: BoxKind.Agent,
    state: WaitingBoxState.AwaitingCommand,
    replacesNode: false,
    createdAt: '2026-12-27T12:00:00.000Z',
    expiresAt: '2026-12-27T12:15:00.000Z',
    codeUsedAt: null,
    ...overrides,
  };
}

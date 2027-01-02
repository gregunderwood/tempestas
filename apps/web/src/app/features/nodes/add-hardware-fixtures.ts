import {
  MachineKind,
  WaitingMachineState,
  type MachineKindOffer,
  type WaitingMachine,
} from '@tempestas/domain';

export const WEB_APP_REASON = 'A web app cannot be set up from here.';
export const PICO_REASON = 'A Pico cannot run the join command.';
export const NOT_SERVED_REASON = 'The mirror does not serve the join command.';

export function kindOffers(
  agentUnavailableReason: string | null = null,
): MachineKindOffer[] {
  return [
    {
      kind: MachineKind.Agent,
      label: 'Linux agent',
      unavailableReason: agentUnavailableReason,
    },
    {
      kind: MachineKind.AgentAndWebApp,
      label: 'Agent and web app',
      unavailableReason: WEB_APP_REASON,
    },
    { kind: MachineKind.Pico, label: 'Pico', unavailableReason: PICO_REASON },
  ];
}

export function waitingMachine(
  overrides: Partial<WaitingMachine> = {},
): WaitingMachine {
  return {
    id: 'bench-machine-id',
    name: 'bench-machine',
    kind: MachineKind.Agent,
    state: WaitingMachineState.AwaitingCommand,
    replacesNode: false,
    createdAt: '2026-12-27T12:00:00.000Z',
    expiresAt: '2026-12-27T12:15:00.000Z',
    codeUsedAt: null,
    ...overrides,
  };
}

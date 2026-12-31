import { MachineKind, type MachineKindOffer } from '@tempestas/domain';
import type { JoinCommandAvailability } from './join-command-source';

interface MachineKindDefinition {
  label: string;
  /** Null when the join command can finish a machine of this kind. */
  unfinishedReason: string | null;
}

const MACHINE_KINDS: Readonly<Record<MachineKind, MachineKindDefinition>> = {
  [MachineKind.Agent]: { label: 'Linux agent', unfinishedReason: null },
  [MachineKind.AgentAndWebApp]: {
    label: 'Agent and web app',
    unfinishedReason:
      'Not ready yet: a follower’s own web app cannot be set up from here. Add the machine as an agent.',
  },
  [MachineKind.Pico]: {
    label: 'Pico',
    unfinishedReason:
      'Not ready yet: a Pico cannot run the join command. Set it up over USB instead, as docs/Infrastructure/MicroPython Agent.md says.',
  },
};

export function listMachineKindOffers(
  joinCommand: JoinCommandAvailability,
): MachineKindOffer[] {
  return Object.values(MachineKind).map((kind) => ({
    kind,
    label: MACHINE_KINDS[kind].label,
    unavailableReason:
      findUnfinishedReason(kind) ??
      (joinCommand.isServed ? null : joinCommand.reason),
  }));
}

export function findUnfinishedReason(kind: MachineKind): string | null {
  return MACHINE_KINDS[kind].unfinishedReason;
}

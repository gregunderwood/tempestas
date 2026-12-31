import { BoxKind, type BoxKindOffer } from '@tempestas/domain';
import type { JoinCommandAvailability } from './join-command-source';

interface BoxKindDefinition {
  label: string;
  /** Null when the join command can finish a box of this kind. */
  unfinishedReason: string | null;
}

const BOX_KINDS: Readonly<Record<BoxKind, BoxKindDefinition>> = {
  [BoxKind.Agent]: { label: 'Linux agent', unfinishedReason: null },
  [BoxKind.AgentAndWebApp]: {
    label: 'Agent and web app',
    unfinishedReason:
      'Not ready yet: a follower’s own web app cannot be set up from here. Add the machine as an agent.',
  },
  [BoxKind.Pico]: {
    label: 'Pico',
    unfinishedReason:
      'Not ready yet: a Pico cannot run the join command. Set it up over USB instead, as docs/Infrastructure/MicroPython Agent.md says.',
  },
};

export function listBoxKindOffers(
  joinCommand: JoinCommandAvailability,
): BoxKindOffer[] {
  return Object.values(BoxKind).map((kind) => ({
    kind,
    label: BOX_KINDS[kind].label,
    unavailableReason:
      findUnfinishedReason(kind) ??
      (joinCommand.isServed ? null : joinCommand.reason),
  }));
}

export function findUnfinishedReason(kind: BoxKind): string | null {
  return BOX_KINDS[kind].unfinishedReason;
}

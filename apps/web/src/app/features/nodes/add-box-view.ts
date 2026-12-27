import {
  WaitingBoxState,
  type AddedBox,
  type BoxKindOffer,
  type Node,
  type WaitingBox,
} from '@tempestas/domain';

export type JoinProgress =
  'awaiting-command' | 'awaiting-hello' | 'joined' | 'ended';

/** Why no kind of box can be added, or null when one can. */
export function findNoKindReason(
  offers: readonly BoxKindOffer[],
): string | null {
  if (offers.some((offer) => offer.unavailableReason === null)) return null;
  return offers[0]?.unavailableReason ?? null;
}

export function describeWaitingBox(box: WaitingBox): string {
  return box.state === WaitingBoxState.AwaitingCommand
    ? `Waiting for its command to be run. Its code works until ${formatClockTime(box.expiresAt)}.`
    : 'Its code was used, and its login is made. Waiting for its first hello.';
}

export function formatClockTime(instant: string): string {
  return new Date(instant).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export interface JoinFacts {
  added: AddedBox;
  waitingBoxes: readonly WaitingBox[];
  nodes: readonly Node[];
  /** The answer to Add box can arrive before the list that holds the box. */
  hasBeenListed: boolean;
}

export function findJoinProgress(facts: JoinFacts): JoinProgress {
  const { box } = facts.added;
  if (facts.nodes.some((node) => node.slug === box.name)) return 'joined';
  const listed = facts.waitingBoxes.find((waiting) => waiting.id === box.id);
  if (listed === undefined) {
    return facts.hasBeenListed ? 'ended' : 'awaiting-command';
  }
  return listed.state === WaitingBoxState.AwaitingCommand
    ? 'awaiting-command'
    : 'awaiting-hello';
}

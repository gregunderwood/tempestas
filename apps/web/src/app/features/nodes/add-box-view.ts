import {
  NodeStatus,
  WaitingBoxState,
  type AddedBox,
  type BoxKindOffer,
  type Node,
  type WaitingBox,
} from '@tempestas/domain';

export type JoinProgress =
  'awaiting-command' | 'awaiting-hello' | 'joined' | 'name-taken' | 'ended';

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
    : 'Its code was used, and its login is made. Waiting for its first hello. If nobody ran its command, cancel it.';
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
  const node = facts.nodes.find(({ slug }) => slug === box.name);
  if (node !== undefined) {
    return node.status === NodeStatus.Admitted ? 'joined' : 'name-taken';
  }
  const listed = facts.waitingBoxes.find((waiting) => waiting.id === box.id);
  if (listed === undefined) {
    return facts.hasBeenListed ? 'ended' : 'awaiting-command';
  }
  return listed.state === WaitingBoxState.AwaitingCommand
    ? 'awaiting-command'
    : 'awaiting-hello';
}

/** The command without its code, so the page can keep the code on one line. */
export function readCommandBeforeCode({ command, code }: AddedBox): string {
  return command.slice(0, command.lastIndexOf(code));
}

import {
  BoxKind,
  NodeStatus,
  WaitingBoxState,
  type AddedBox,
  type BoxKindOffer,
  type Node,
  type WaitingBox,
} from '@tempestas/domain';

export type JoinProgress =
  'awaiting-command' | 'awaiting-hello' | 'joined' | 'name-taken' | 'ended';

export type HardwareType = 'controller' | 'agent';

export interface HardwareChoice {
  type: HardwareType;
  label: string;
  title: string;
  description: string;
}

export const HARDWARE_CHOICES: readonly HardwareChoice[] = [
  {
    type: 'controller',
    label: 'Controller',
    title: 'Add a controller',
    description:
      'A second computer that runs tempestas: this web app and a copy of the history, with its own relays and sensors.',
  },
  {
    type: 'agent',
    label: 'Agent',
    title: 'Add an agent',
    description:
      'A Raspberry Pi or a Pico that only holds relays and sensors, and does what this leader tells it.',
  },
];

const HARDWARE_TYPES: Readonly<Record<BoxKind, HardwareType>> = {
  [BoxKind.AgentAndWebApp]: 'controller',
  [BoxKind.Agent]: 'agent',
  [BoxKind.Pico]: 'agent',
};

export function listOffersOfType(
  offers: readonly BoxKindOffer[],
  type: HardwareType,
): BoxKindOffer[] {
  return offers.filter(({ kind }) => HARDWARE_TYPES[kind] === type);
}

export function findFirstAvailableKind(
  offers: readonly BoxKindOffer[],
): BoxKind | null {
  return offers.find(isAvailable)?.kind ?? null;
}

function isAvailable({ unavailableReason }: BoxKindOffer): boolean {
  return unavailableReason === null;
}

/** Why no kind of hardware can be added, or null when one can. */
export function findNoKindReason(
  offers: readonly BoxKindOffer[],
): string | null {
  if (offers.some(isAvailable)) return null;
  return offers[0]?.unavailableReason ?? null;
}

export function describeWaitingBox(box: WaitingBox): string {
  const time = formatClockTime(box.expiresAt);
  if (box.state === WaitingBoxState.AwaitingHello) {
    const cutOff = box.replacesNode ? ` The old ${box.name} is cut off.` : '';
    return `Its code was used, and its login is made.${cutOff} Waiting for its first hello: its login is removed if it has not connected by ${time}. If nobody ran its command, cancel it.`;
  }
  const replaced = box.replacesNode
    ? ` It replaces the agent ${box.name}, which stays as it is until then.`
    : '';
  return `Waiting for its command to be run.${replaced} Its code works until ${time}.`;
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
  /** Null at first: the answer to Add hardware can arrive before the list that holds the box. */
  lastListed: WaitingBox | null;
}

export function findJoinProgress(facts: JoinFacts): JoinProgress {
  const { box } = facts.added;
  const node = facts.nodes.find(({ slug }) => slug === box.name);
  if (node !== undefined && !box.replacesNode) {
    return node.status === NodeStatus.Admitted ? 'joined' : 'name-taken';
  }
  const listed = facts.waitingBoxes.find((waiting) => waiting.id === box.id);
  if (listed !== undefined) {
    return listed.state === WaitingBoxState.AwaitingCommand
      ? 'awaiting-command'
      : 'awaiting-hello';
  }
  if (facts.lastListed === null) return 'awaiting-command';
  return hasReplacementSaidHello(node, facts.lastListed) ? 'joined' : 'ended';
}

// The old box was cut off when the code was used, so only the new one can have been seen since.
function hasReplacementSaidHello(
  node: Node | undefined,
  { codeUsedAt }: WaitingBox,
): boolean {
  if (!node?.lastSeenAt || codeUsedAt === null) return false;
  return new Date(node.lastSeenAt) > new Date(codeUsedAt);
}

/** The command without its code, so the page can keep the code on one line. */
export function readCommandBeforeCode({ command, code }: AddedBox): string {
  return command.slice(0, command.lastIndexOf(code));
}

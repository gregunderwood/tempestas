import {
  MachineKind,
  NodeStatus,
  WaitingMachineState,
  type AddedMachine,
  type MachineKindOffer,
  type Node,
  type WaitingMachine,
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

const HARDWARE_TYPES: Readonly<Record<MachineKind, HardwareType>> = {
  [MachineKind.AgentAndWebApp]: 'controller',
  [MachineKind.Agent]: 'agent',
  [MachineKind.Pico]: 'agent',
};

export function listOffersOfType(
  offers: readonly MachineKindOffer[],
  type: HardwareType,
): MachineKindOffer[] {
  return offers.filter(({ kind }) => HARDWARE_TYPES[kind] === type);
}

export function findFirstAvailableKind(
  offers: readonly MachineKindOffer[],
): MachineKind | null {
  return offers.find(isAvailable)?.kind ?? null;
}

function isAvailable({ unavailableReason }: MachineKindOffer): boolean {
  return unavailableReason === null;
}

/** Why no kind of hardware can be added, or null when one can. */
export function findNoKindReason(
  offers: readonly MachineKindOffer[],
): string | null {
  if (offers.some(isAvailable)) return null;
  return offers[0]?.unavailableReason ?? null;
}

export function describeWaitingMachine(machine: WaitingMachine): string {
  const time = formatClockTime(machine.expiresAt);
  if (machine.state === WaitingMachineState.AwaitingHello) {
    const cutOff = machine.replacesNode
      ? ` The old ${machine.name} is cut off.`
      : '';
    return `Its code was used, and its login is made.${cutOff} Waiting for its first hello: its login is removed if it has not connected by ${time}. If nobody ran its command, cancel it.`;
  }
  const replaced = machine.replacesNode
    ? ` It replaces the agent ${machine.name}, which stays as it is until then.`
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
  added: AddedMachine;
  waitingMachines: readonly WaitingMachine[];
  nodes: readonly Node[];
  /** Null at first: the answer to Add hardware can arrive before the list that holds the machine. */
  lastListed: WaitingMachine | null;
}

export function findJoinProgress(facts: JoinFacts): JoinProgress {
  const { machine } = facts.added;
  const node = facts.nodes.find(({ slug }) => slug === machine.name);
  if (node !== undefined && !machine.replacesNode) {
    return node.status === NodeStatus.Admitted ? 'joined' : 'name-taken';
  }
  const listed = facts.waitingMachines.find(
    (waiting) => waiting.id === machine.id,
  );
  if (listed !== undefined) {
    return listed.state === WaitingMachineState.AwaitingCommand
      ? 'awaiting-command'
      : 'awaiting-hello';
  }
  if (facts.lastListed === null) return 'awaiting-command';
  return hasReplacementSaidHello(node, facts.lastListed) ? 'joined' : 'ended';
}

// The old machine was cut off when the code was used, so only the new one can have been seen since.
function hasReplacementSaidHello(
  node: Node | undefined,
  { codeUsedAt }: WaitingMachine,
): boolean {
  if (!node?.lastSeenAt || codeUsedAt === null) return false;
  return new Date(node.lastSeenAt) > new Date(codeUsedAt);
}

/** The command without its code, so the page can keep the code on one line. */
export function readCommandBeforeCode({ command, code }: AddedMachine): string {
  return command.slice(0, command.lastIndexOf(code));
}

import type { NodeId } from '../nodes/node.model';

/** What a machine is added as; it decides what the join command installs, never how the server treats its node. */
export enum MachineKind {
  Agent = 'agent',
  AgentAndWebApp = 'agent-and-web-app',
  Pico = 'pico',
}

export interface MachineKindOffer {
  kind: MachineKind;
  label: string;
  /** Null when a machine of this kind can be added now. */
  unavailableReason: string | null;
}

export enum WaitingMachineState {
  /** Its code has not been used, and stops working at `expiresAt`. */
  AwaitingCommand = 'awaiting-command',
  /** Its code was exchanged for its broker login, which is removed at `expiresAt` if it has not said hello by then. */
  AwaitingHello = 'awaiting-hello',
}

/** A machine added on the leader that has not joined yet. Every viewer reads it, so it never carries the code. */
export interface WaitingMachine {
  id: string;
  /** The name its node will say hello with. */
  name: NodeId;
  kind: MachineKind;
  state: WaitingMachineState;
  /** It takes the place of the node that has its name. */
  replacesNode: boolean;
  createdAt: string;
  expiresAt: string;
  codeUsedAt: string | null;
}

export interface WaitingMachinesChanged {
  machines: WaitingMachine[];
}

export interface AddMachinePayload {
  name: string;
  kind: MachineKind;
  /** The owner's confirmation that the machine takes the place of the node that has this name. */
  replacesNode?: boolean;
}

/** The one answer that carries the code. */
export interface AddedMachine {
  machine: WaitingMachine;
  code: string;
  /** What to paste on the new machine, with the code filled in. */
  command: string;
}

export interface JoinMachinePayload {
  code: string;
}

export interface BrokerCredentials {
  username: string;
  password: string;
}

/** The one answer that carries the machine's broker password: what the machine needs to set itself up. */
export interface JoinedMachine {
  nodeId: NodeId;
  kind: MachineKind;
  mqttUrl: string;
  /** What the machine's agent signs in to the broker with. */
  nodeLogin: BrokerCredentials;
}

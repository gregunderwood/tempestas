import type { NodeId } from '../nodes/node.model';

/** What a box is added as; it decides what the join command installs, never how the server treats its node. */
export enum BoxKind {
  Agent = 'agent',
  AgentAndWebApp = 'agent-and-web-app',
  Pico = 'pico',
}

export interface BoxKindOffer {
  kind: BoxKind;
  label: string;
  /** Null when a box of this kind can be added now. */
  unavailableReason: string | null;
}

export enum WaitingBoxState {
  /** Its code has not been used, and stops working at `expiresAt`. */
  AwaitingCommand = 'awaiting-command',
  /** Its code was exchanged for its broker login, which is removed at `expiresAt` if it has not said hello by then. */
  AwaitingHello = 'awaiting-hello',
}

/** A box added on the leader that has not joined yet. Every viewer reads it, so it never carries the code. */
export interface WaitingBox {
  id: string;
  /** The name its node will say hello with. */
  name: NodeId;
  kind: BoxKind;
  state: WaitingBoxState;
  /** It takes the place of the node that has its name. */
  replacesNode: boolean;
  createdAt: string;
  expiresAt: string;
  codeUsedAt: string | null;
}

export interface WaitingBoxesChanged {
  boxes: WaitingBox[];
}

export interface AddBoxPayload {
  name: string;
  kind: BoxKind;
  /** The owner's confirmation that the box takes the place of the node that has this name. */
  replacesNode?: boolean;
}

/** The one answer that carries the code. */
export interface AddedBox {
  box: WaitingBox;
  code: string;
  /** What to paste on the new box, with the code filled in. */
  command: string;
}

export interface JoinBoxPayload {
  code: string;
}

export interface BrokerCredentials {
  username: string;
  password: string;
}

/** The one answer that carries the box's broker password: what the box needs to set itself up. */
export interface JoinedBox {
  nodeId: NodeId;
  kind: BoxKind;
  mqttUrl: string;
  /** What the box's agent signs in to the broker with. */
  nodeLogin: BrokerCredentials;
}

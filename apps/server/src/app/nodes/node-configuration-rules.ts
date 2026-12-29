import {
  ApiErrorCode,
  BUS_NAMES,
  DEAD_MAN_CONTRACT,
  NO_BOARD_SETTINGS,
  NO_SENSOR,
  NodeConfigurationOutcome,
  NodeStatus,
  findBusOnPin,
  findFailsafeLevel,
  findSendableDeadMan,
  isOnContract,
  isSameConfiguration,
  type BoardSettings,
  type BootLevel,
  type NodeConfigSensor,
  type NodeConfigurationLine,
  type NodeConfigurationRequest,
  type NodeConfigurationSend,
  type NodeDeadMan,
} from '@tempestas/domain';
import { describeError } from '../common/describe-error';
import type { DeviceEntity } from '../devices/models';
import type { NodeConfigResultReport } from '../hardware/hardware.service';
import type { NodeConfigurationEntity, NodeEntity } from './models';

/** Longer than the command's own expiry, so a node that judged it in time has answered. */
export const NODE_CONFIGURATION_ANSWER_TIMEOUT_MS = 60_000;

export interface SendRefusal {
  code: ApiErrorCode;
  message: string;
}

export interface SendConditions {
  isLeader: boolean;
  isOnline: boolean;
}

export function buildConfigurationLines(
  devices: DeviceEntity[],
): NodeConfigurationLine[] {
  return [...devices]
    .sort((first, second) => first.gpio - second.gpio)
    .map((device) => ({
      deviceId: device.id,
      deviceName: device.name,
      pin: device.gpio,
      onLevel: device.onLevel,
      isOnWhenCutOff: device.isOnWhenCutOff,
      failsafe: findFailsafeLevel(device.onLevel, device.isOnWhenCutOff),
    }));
}

export function readSensorSettings(node: NodeEntity): NodeConfigSensor {
  return node.sensorSettings ?? NO_SENSOR;
}

export function readDeadMan(node: NodeEntity): NodeDeadMan {
  return {
    chosenS: node.deadManS ?? null,
    runningS: node.runningDeadManS ?? null,
    isSettable: describeWhyNoDeadMan(node) === null,
  };
}

// An agent from before the dead-man would ignore the field and answer accepted, still running its default.
export function describeWhyNoDeadMan(node: NodeEntity): string | null {
  if (!node.takesConfig) {
    return `"${node.slug}" takes no settings from the leader, so its dead-man is set on the node itself.`;
  }
  if (!isOnContract(node.capabilities, DEAD_MAN_CONTRACT)) {
    return `"${node.slug}" runs an agent from before contract ${DEAD_MAN_CONTRACT.major}.${DEAD_MAN_CONTRACT.minor}, which cannot take a dead-man. Update the agent first.`;
  }
  return null;
}

/** Null for a node with no helper that writes them, which is never sent any. */
export function readBoardSettings(node: NodeEntity): BoardSettings | null {
  if (!node.board?.takesSettings) return null;
  return node.boardSettings ?? NO_BOARD_SETTINGS;
}

/** What the server would send now; lines with no chosen failsafe level are left for the refusal to name. */
export function buildIntendedConfiguration(
  node: NodeEntity,
  lines: NodeConfigurationLine[],
): Required<NodeConfigurationRequest> {
  return {
    sensor: readSensorSettings(node),
    lines: lines.flatMap((line) =>
      line.failsafe === null
        ? []
        : [{ pin: line.pin, failsafe: line.failsafe }],
    ),
    deadManS: findSendableDeadMan(readDeadMan(node)),
    boardSettings: readBoardSettings(node),
  };
}

// In order of what the person can do about it: the server first, then the node, then its devices.
export function findSendRefusal(
  node: NodeEntity,
  lines: NodeConfigurationLine[],
  conditions: SendConditions,
): SendRefusal | null {
  if (!conditions.isLeader) {
    return {
      code: ApiErrorCode.ControllerIsFollower,
      message: 'This server is a follower; only the leader configures nodes.',
    };
  }
  if (node.status !== NodeStatus.Admitted) {
    return {
      code: ApiErrorCode.NodeNotAdmitted,
      message: `"${node.slug}" is not admitted.`,
    };
  }
  if (!node.takesConfig) {
    return {
      code: ApiErrorCode.ConfigurationNotSendable,
      message: `"${node.slug}" takes no settings from the leader: it is configured on the node itself, or its agent cannot take them.`,
    };
  }
  if (!conditions.isOnline) {
    return {
      code: ApiErrorCode.NodeOffline,
      message: `"${node.slug}" is offline.`,
    };
  }
  const undecided = lines.filter((line) => line.failsafe === null);
  if (undecided.length > 0) {
    const names = undecided.map((line) => line.deviceName).join(', ');
    return {
      code: ApiErrorCode.ConfigurationNotSendable,
      message: `Choose what each of these does while the node is cut off: ${names}.`,
    };
  }
  return findBusPinRefusal(node, lines);
}

function findBusPinRefusal(
  node: NodeEntity,
  lines: NodeConfigurationLine[],
): SendRefusal | null {
  const boardSettings = readBoardSettings(node);
  if (boardSettings === null) return null;
  for (const line of lines) {
    const bus = findBusOnPin(line.pin, boardSettings, node.board);
    if (bus === null) continue;
    return {
      code: ApiErrorCode.ConfigurationNotSendable,
      message: `${line.deviceName} is on BCM ${line.pin}, which carries ${BUS_NAMES[bus]}. Move one of them.`,
    };
  }
  return null;
}

// Above what the node runs too: another leader's database, a promoted follower's or a rebuilt one, may have sent it.
export function nextRevision(
  lastSentRevision: number | null,
  runningRevision: number | null,
): number {
  return Math.max(lastSentRevision ?? 0, runningRevision ?? 0) + 1;
}

/** A later answer still replaces "no answer"; a second answer to the same send is a repeat. */
export function isAwaitedAnswer(
  send: NodeConfigurationEntity,
  result: NodeConfigResultReport,
): boolean {
  const isAwaitingAnswer =
    send.outcome === NodeConfigurationOutcome.Sent ||
    send.outcome === NodeConfigurationOutcome.NoAnswer;
  return isAwaitingAnswer && send.revision === result.revision;
}

export function applyResult(
  send: NodeConfigurationEntity,
  result: NodeConfigResultReport,
  now: Date,
): void {
  send.outcome = result.accepted
    ? NodeConfigurationOutcome.Accepted
    : NodeConfigurationOutcome.Refused;
  send.reason = result.reason;
  send.refusedPins = result.refusedPins;
  send.answeredAt = now;
}

export function isUnanswered(
  send: NodeConfigurationEntity,
  now: Date,
): boolean {
  return (
    send.outcome === NodeConfigurationOutcome.Sent &&
    now.getTime() - send.sentAt.getTime() >=
      NODE_CONFIGURATION_ANSWER_TIMEOUT_MS
  );
}

export function markUnanswered(send: NodeConfigurationEntity): void {
  send.outcome = NodeConfigurationOutcome.NoAnswer;
  send.reason = `no answer within ${NODE_CONFIGURATION_ANSWER_TIMEOUT_MS / 1000} s`;
}

export function markUnconfirmed(
  send: NodeConfigurationEntity,
  error: unknown,
): void {
  send.outcome = NodeConfigurationOutcome.NoAnswer;
  send.reason = `not confirmed sent: ${describeError(error)}`;
}

/** The send the node names by id, so never another leader's same-numbered one, at the revision it reports. */
export function findRunningSend(
  node: NodeEntity,
  sendsById: ReadonlyMap<string, NodeConfigurationEntity>,
): NodeConfigurationEntity | null {
  if (node.configId === null) return null;
  const send = sendsById.get(node.configId);
  if (!send || send.revision !== node.configRevision) return null;
  return send;
}

/** What the boot file was last given, for a node whose agent now writes none of it. */
export function findStrandedBootLevels(
  node: NodeEntity,
  sendsNewestFirst: Iterable<NodeConfigurationEntity>,
): BootLevel[] {
  if (node.board?.takesSettings) return [];
  for (const send of sendsNewestFirst) {
    if (send.boardSettings === null || !wasTakenByNode(node, send)) continue;
    return send.lines.map(({ pin, failsafe }) => ({ pin, level: failsafe }));
  }
  return [];
}

// A node that names the send took it, even when its answer was lost.
function wasTakenByNode(
  node: NodeEntity,
  send: NodeConfigurationEntity,
): boolean {
  return (
    send.outcome === NodeConfigurationOutcome.Accepted ||
    send.id === node.configId
  );
}

export function isUpToDate(
  node: NodeEntity,
  lines: NodeConfigurationLine[],
  runningSend: NodeConfigurationEntity | null,
): boolean {
  if (!runningSend) return false;
  if (lines.some((line) => line.failsafe === null)) return false;
  const intended = buildIntendedConfiguration(node, lines);
  return (
    isSameConfiguration(intended, {
      ...runningSend,
      // A node that can no longer write them still runs the rest of what it was sent.
      boardSettings: node.board?.takesSettings
        ? runningSend.boardSettings
        : null,
    }) && reportsDeadMan(node, intended.deadManS)
  );
}

// The node's own word, so the page never calls a dead-man up to date that the node is not running.
function reportsDeadMan(node: NodeEntity, deadManS: number | null): boolean {
  return deadManS === null || node.runningDeadManS === deadManS;
}

export function toNodeConfigurationSend(
  send: NodeConfigurationEntity,
): NodeConfigurationSend {
  return {
    id: send.id,
    revision: send.revision,
    sensor: send.sensor,
    lines: send.lines,
    deadManS: send.deadManS,
    boardSettings: send.boardSettings,
    outcome: send.outcome,
    reason: send.reason,
    refusedPins: send.refusedPins,
    sentAt: send.sentAt.toISOString(),
    answeredAt: send.answeredAt?.toISOString() ?? null,
  };
}

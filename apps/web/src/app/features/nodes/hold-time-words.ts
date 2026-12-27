import {
  DEFAULT_DEAD_MAN_S,
  MAX_DEAD_MAN_S,
  MIN_DEAD_MAN_S,
  NodeConfigurationOutcome,
  describeDeadManProblem,
  findSendableDeadMan,
  type NodeConfigurationSend,
  type NodeConfigurationSummary,
  type NodeDeadMan,
} from '@tempestas/domain';
import { SECONDS_PER_MINUTE } from '../../shared/time';
import { joinNames } from './node-configuration-view';

export interface HoldTimeParts {
  minutes: number | null;
  seconds: number | null;
}

export type HoldTimeChoice = { deadManS: number | null } | { problem: string };

export function formatHoldTime(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
  const seconds = totalSeconds % SECONDS_PER_MINUTE;
  if (minutes === 0) return `${seconds} s`;
  if (seconds === 0) return `${minutes} min`;
  return `${minutes} min ${seconds} s`;
}

const DEFAULT_HOLD_TIME = formatHoldTime(DEFAULT_DEAD_MAN_S);

/** Only what the node reported, or the default an agent too old to report it is known to run. */
export function describeHoldTimeInForce(
  summary: NodeConfigurationSummary,
): string | null {
  const heldS = findHoldTimeInForce(summary);
  if (heldS === null) return null;
  return `After losing the server, this node holds each relay as it is for ${formatHoldTime(heldS)}, then puts it at its cut-off level.`;
}

export function describeHoldTimeNote(
  summary: NodeConfigurationSummary,
): string | null {
  const { deadMan } = summary;
  if (!summary.takesConfig) return null;
  if (!deadMan.isSettable) return describeTooOldAgent(deadMan);
  if (deadMan.runningS === findChosenHoldTime(deadMan)) {
    return deadMan.chosenS === null
      ? `Nobody has chosen a time, so it keeps its agent’s default of ${DEFAULT_HOLD_TIME}.`
      : null;
  }
  const isNothingKnownYet =
    deadMan.runningS === null && deadMan.chosenS === null;
  return isNothingKnownYet ? null : describeChoiceNotInForce(summary);
}

export function describeHoldTimeSend(
  summary: NodeConfigurationSummary,
): string | null {
  const nextS = findSendableDeadMan(summary.deadMan) ?? DEFAULT_DEAD_MAN_S;
  const heldS = findHoldTimeInForce(summary);
  const isChanging = heldS !== nextS;
  if (summary.lines.length === 0 && !isChanging) return null;
  const instead =
    isChanging && heldS !== null ? `, instead of ${formatHoldTime(heldS)}` : '';
  const hold = `${isChanging ? 'Holds' : 'Still holds'} each load as it is for ${formatHoldTime(nextS)} after losing the server${instead}.`;
  return [hold, describeCutOffOutcome(summary)].filter(Boolean).join(' ');
}

/** A time saved before the node went back to an older agent, which the send leaves out. */
export function describeUnusedHoldTime(
  summary: NodeConfigurationSummary,
): string | null {
  const { chosenS, isSettable } = summary.deadMan;
  if (isSettable || chosenS === null) return null;
  return `The ${formatHoldTime(chosenS)} saved here is not used: the agent on this node is too old to take it.`;
}

export function describeSentHoldTime(send: NodeConfigurationSend): string {
  return send.deadManS === null
    ? `hold time ${DEFAULT_HOLD_TIME}, the default`
    : `hold time ${formatHoldTime(send.deadManS)}`;
}

export function splitHoldTime(deadManS: number | null): HoldTimeParts {
  if (deadManS === null) return { minutes: null, seconds: null };
  return {
    minutes: Math.floor(deadManS / SECONDS_PER_MINUTE),
    seconds: deadManS % SECONDS_PER_MINUTE,
  };
}

/** Both left blank choose the agent's default. */
export function readHoldTimeChoice(parts: HoldTimeParts): HoldTimeChoice {
  if (parts.minutes === null && parts.seconds === null) {
    return { deadManS: null };
  }
  const minutes = parts.minutes ?? 0;
  const seconds = parts.seconds ?? 0;
  const deadManS = minutes * SECONDS_PER_MINUTE + seconds;
  const isAllowed =
    minutes >= 0 && seconds >= 0 && describeDeadManProblem(deadManS) === null;
  if (isAllowed) return { deadManS };
  return {
    problem: `Choose from ${formatHoldTime(MIN_DEAD_MAN_S)} to ${formatHoldTime(MAX_DEAD_MAN_S)}, in whole seconds.`,
  };
}

function findChosenHoldTime(deadMan: NodeDeadMan): number {
  return deadMan.chosenS ?? DEFAULT_DEAD_MAN_S;
}

function findHoldTimeInForce(summary: NodeConfigurationSummary): number | null {
  const isKnownToRunDefault =
    summary.takesConfig && !summary.deadMan.isSettable;
  return (
    summary.deadMan.runningS ??
    (isKnownToRunDefault ? DEFAULT_DEAD_MAN_S : null)
  );
}

function describeTooOldAgent(deadMan: NodeDeadMan): string {
  const unused =
    deadMan.chosenS === null
      ? ''
      : ` The ${formatHoldTime(deadMan.chosenS)} saved here is not used.`;
  return `That is its agent’s default, and this agent is too old to take another time.${unused} Update the agent to choose one.`;
}

function describeChoiceNotInForce(summary: NodeConfigurationSummary): string {
  const choice =
    summary.deadMan.chosenS === null
      ? `The default of ${DEFAULT_HOLD_TIME}`
      : formatHoldTime(summary.deadMan.chosenS);
  return isChoiceSent(summary)
    ? `${choice} was sent, and is not in force until the node reports it.`
    : `${choice} is chosen here but not sent, so it is not in force.`;
}

function isChoiceSent({
  lastSend,
  deadMan,
}: NodeConfigurationSummary): boolean {
  if (!lastSend || lastSend.deadManS !== deadMan.chosenS) return false;
  return (
    lastSend.outcome === NodeConfigurationOutcome.Sent ||
    lastSend.outcome === NodeConfigurationOutcome.Accepted
  );
}

function describeCutOffOutcome(summary: NodeConfigurationSummary): string {
  const outcomes = [
    describeLoadsGoing(listLoadNames(summary, true), 'on'),
    describeLoadsGoing(listLoadNames(summary, false), 'off'),
  ].filter((outcome) => outcome !== '');
  return outcomes.length === 0 ? '' : `Then ${outcomes.join(', and ')}.`;
}

function listLoadNames(
  summary: NodeConfigurationSummary,
  isOnWhenCutOff: boolean,
): string[] {
  return summary.lines
    .filter((line) => line.isOnWhenCutOff === isOnWhenCutOff)
    .map((line) => line.deviceName);
}

function describeLoadsGoing(
  names: readonly string[],
  state: 'on' | 'off',
): string {
  if (names.length === 0) return '';
  return `${joinNames(names)} ${names.length === 1 ? 'goes' : 'go'} ${state}`;
}

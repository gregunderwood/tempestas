/** The helper's request line and status, as apps/server/packaging/run-broker-login reads and writes them. */

export type BrokerLoginAction = 'make' | 'replace' | 'remove';
export type BrokerLoginKind = 'node' | 'follower';

export interface BrokerLoginRequest {
  action: BrokerLoginAction;
  kind: BrokerLoginKind;
  machine: string;
}

export type BrokerLoginState =
  'made' | 'replaced' | 'removed' | 'refused' | 'failed';

export interface BrokerLoginOutcome {
  request: string;
  login: string;
  state: BrokerLoginState;
  reason: string;
}

const MACHINE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const MACHINE_NAME_CHARACTER_LIMIT = 63;
const RESERVED_NAME_PREFIX = 'tempestas';
const FOLLOWER_LOGIN_SUFFIX = '-server';
const REQUEST_ID_PREFIX = 'login-';
const STATES: readonly BrokerLoginState[] = [
  'made',
  'replaced',
  'removed',
  'refused',
  'failed',
];
const STATES_THAT_HAND_OVER_A_PASSWORD: readonly BrokerLoginState[] = [
  'made',
  'replaced',
];
const LOGIN_EXISTS_REASON = 'already has a login; ask to replace it.';
const GENERATED_PASSWORD_PATTERN = /^[A-Za-z0-9]{32}$/;

/** Says why the helper would refuse this machine's name, or null when it would not. */
export function findMachineNameProblem(machine: string): string | null {
  if (
    !MACHINE_NAME_PATTERN.test(machine) ||
    machine.length > MACHINE_NAME_CHARACTER_LIMIT
  ) {
    return `A name is lower-case letters, digits and -, at most ${MACHINE_NAME_CHARACTER_LIMIT} characters.`;
  }
  if (isReservedName(machine)) {
    return `A name may not be or begin with ${RESERVED_NAME_PREFIX}, nor end in ${FOLLOWER_LOGIN_SUFFIX}: the system's own logins use those.`;
  }
  return null;
}

// The system's own logins and roles all begin with tempestas, and a follower's login is its machine's name and -server.
function isReservedName(machine: string): boolean {
  return (
    machine === RESERVED_NAME_PREFIX ||
    machine.startsWith(`${RESERVED_NAME_PREFIX}-`) ||
    machine.endsWith(FOLLOWER_LOGIN_SUFFIX)
  );
}

export function buildBrokerLoginRequestId(uniqueId: string): string {
  return `${REQUEST_ID_PREFIX}${uniqueId}`;
}

export function composeBrokerLoginRequestLine(
  requestId: string,
  request: BrokerLoginRequest,
): string {
  return `${requestId} ${request.action} ${request.kind} ${request.machine}\n`;
}

/** The helper's status.json, or null when it is not one the helper wrote. */
export function parseBrokerLoginOutcome(
  text: string,
): BrokerLoginOutcome | null {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(document)) {
    return null;
  }
  const { request, login, state, reason } = document;
  if (
    typeof request !== 'string' ||
    typeof login !== 'string' ||
    typeof reason !== 'string' ||
    !isBrokerLoginState(state)
  ) {
    return null;
  }
  return { request, login, state, reason };
}

export function handsOverPassword(state: BrokerLoginState): boolean {
  return STATES_THAT_HAND_OVER_A_PASSWORD.includes(state);
}

/** Whether a make was refused only because the machine's login is already there. */
export function isRefusedAsExisting(outcome: BrokerLoginOutcome): boolean {
  return (
    outcome.state === 'refused' &&
    outcome.reason === `${outcome.login} ${LOGIN_EXISTS_REASON}`
  );
}

/** The password file's text as the helper writes it, or null when it is not one the helper made. */
export function readGeneratedPassword(text: string): string | null {
  const password = text.trimEnd();
  return GENERATED_PASSWORD_PATTERN.test(password) ? password : null;
}

function isBrokerLoginState(value: unknown): value is BrokerLoginState {
  return STATES.includes(value as BrokerLoginState);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

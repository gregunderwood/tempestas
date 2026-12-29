/** The helper's request line and status, as apps/server/packaging/run-broker-login reads and writes them. */

export type BrokerLoginAction = 'make' | 'replace' | 'remove';
export type BrokerLoginKind = 'node' | 'follower';

export interface BrokerLoginRequest {
  action: BrokerLoginAction;
  kind: BrokerLoginKind;
  box: string;
}

export type BrokerLoginState =
  'made' | 'replaced' | 'removed' | 'refused' | 'failed';

export interface BrokerLoginOutcome {
  request: string;
  login: string;
  state: BrokerLoginState;
  reason: string;
}

const BOX_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const BOX_NAME_CHARACTER_LIMIT = 63;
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

/** Says why the helper would refuse this box's name, or null when it would not. */
export function findBoxNameProblem(box: string): string | null {
  if (!BOX_NAME_PATTERN.test(box) || box.length > BOX_NAME_CHARACTER_LIMIT) {
    return `A box name is lower-case letters, digits and -, at most ${BOX_NAME_CHARACTER_LIMIT} characters.`;
  }
  if (isReservedName(box)) {
    return `A box name may not be or begin with ${RESERVED_NAME_PREFIX}, nor end in ${FOLLOWER_LOGIN_SUFFIX}: the system's own logins use those.`;
  }
  return null;
}

// The system's own logins and roles all begin with tempestas, and a follower's login is its box's name and -server.
function isReservedName(box: string): boolean {
  return (
    box === RESERVED_NAME_PREFIX ||
    box.startsWith(`${RESERVED_NAME_PREFIX}-`) ||
    box.endsWith(FOLLOWER_LOGIN_SUFFIX)
  );
}

export function buildBrokerLoginRequestId(uniqueId: string): string {
  return `${REQUEST_ID_PREFIX}${uniqueId}`;
}

export function composeBrokerLoginRequestLine(
  requestId: string,
  request: BrokerLoginRequest,
): string {
  return `${requestId} ${request.action} ${request.kind} ${request.box}\n`;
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

/** Whether a make was refused only because the box's login is already there. */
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

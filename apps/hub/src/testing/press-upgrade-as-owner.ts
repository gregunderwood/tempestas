import type { HubSystemStatus } from '@tempestas/domain';
import { followAuthorization } from './follow-authorization';

const USAGE =
  'Usage: press-upgrade-as-owner <hub address> <owner email> <release> [refused|untaken]';
const EXPECT_REFUSAL = 'refused';
const EXPECT_UNTAKEN = 'untaken';
const TAKEN_BACK_WORDS = 'the hub took it back';
const OFFER_WAIT_MILLISECONDS = 60_000;
const UPGRADE_WAIT_MILLISECONDS = 240_000;
const POLL_MILLISECONDS = 1_000;

const cookies = new Map<string, string>();

/** Signs in and presses Upgrade over HTTP, as the hub's page does, for the package check to run on a machine. */
async function pressUpgradeAsOwner(): Promise<void> {
  const [hubAddress, ownerEmail, release, expectation] = process.argv.slice(2);
  if (!hubAddress || !ownerEmail || !release) {
    throw new Error(USAGE);
  }
  const hub = new URL(hubAddress);
  await signIn(hub, ownerEmail);
  await waitForStatus(
    hub,
    `the hub to offer ${release}`,
    OFFER_WAIT_MILLISECONDS,
    (status) => status.release?.available?.version === release,
  );
  const answer = await askForUpgrade(hub, release);
  if (expectation === EXPECT_REFUSAL) {
    await requireRefusal(answer);
    return;
  }
  if (!answer.ok) {
    throw new Error(
      `The hub answered ${answer.status}: ${await answer.text()}`,
    );
  }
  console.log(`The hub took the request for ${release}`);
  if (expectation === EXPECT_UNTAKEN) {
    await requireTakenBack(hub, release);
    return;
  }
  await followUpgrade(hub, release);
}

async function signIn(hub: URL, ownerEmail: string): Promise<void> {
  const started = await send(hub, '/api/auth/sign-in');
  const issuerPage = new URL(started.headers.get('location') ?? '');
  const callback = await followAuthorization(issuerPage, ownerEmail);
  await send(hub, `${callback.pathname}${callback.search}`);
  const signedIn = await send(hub, '/api/auth/me');
  if (!signedIn.ok) {
    throw new Error(`Signing in ended with ${signedIn.status}`);
  }
}

function askForUpgrade(hub: URL, release: string): Promise<Response> {
  return send(hub, '/api/system/upgrade', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ release }),
  });
}

async function requireRefusal(answer: Response): Promise<void> {
  if (answer.ok) {
    throw new Error('The hub took a request it should have refused');
  }
  const { message } = (await answer.json()) as { message: string };
  console.log(`The hub refused with ${answer.status}: ${message}`);
}

async function requireTakenBack(hub: URL, release: string): Promise<void> {
  const status = await waitForStatus(
    hub,
    `the hub to take its request for ${release} back`,
    UPGRADE_WAIT_MILLISECONDS,
    (current) => hasUpgradeEnded(current, release),
  );
  const reason = status.release?.lastUpgrade?.reason ?? '';
  if (!reason.includes(TAKEN_BACK_WORDS)) {
    throw new Error(`The request nobody took ended with: ${reason}`);
  }
  console.log(`The hub says: ${reason}`);
}

async function followUpgrade(hub: URL, release: string): Promise<void> {
  const status = await waitForStatus(
    hub,
    `the upgrade to ${release} to finish`,
    UPGRADE_WAIT_MILLISECONDS,
    (current) => hasUpgradeEnded(current, release),
  );
  const { runningVersion, lastUpgrade } = status.release ?? {};
  if (runningVersion !== release || lastUpgrade?.state !== 'installed') {
    throw new Error(
      `The hub runs ${runningVersion} after an upgrade that ended ${lastUpgrade?.state}: ${lastUpgrade?.reason}`,
    );
  }
  console.log(`The hub says it runs ${release}, and that it was installed`);
}

function hasUpgradeEnded(status: HubSystemStatus, release: string): boolean {
  const lastUpgrade = status.release?.lastUpgrade;
  return lastUpgrade?.release === release && lastUpgrade.state !== 'installing';
}

async function waitForStatus(
  hub: URL,
  awaited: string,
  waitMilliseconds: number,
  isReached: (status: HubSystemStatus) => boolean,
): Promise<HubSystemStatus> {
  const deadline = Date.now() + waitMilliseconds;
  let lastStatus: HubSystemStatus | null = null;
  while (Date.now() < deadline) {
    lastStatus = await readStatus(hub);
    if (lastStatus && isReached(lastStatus)) {
      return lastStatus;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MILLISECONDS));
  }
  throw new Error(
    `Waited for ${awaited}; last read ${JSON.stringify(lastStatus)}`,
  );
}

// Null while the hub restarts.
async function readStatus(hub: URL): Promise<HubSystemStatus | null> {
  try {
    const answer = await send(hub, '/api/system/release');
    return answer.ok ? ((await answer.json()) as HubSystemStatus) : null;
  } catch {
    return null;
  }
}

async function send(
  hub: URL,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const answer = await fetch(new URL(path, hub), {
    ...init,
    redirect: 'manual',
    headers: {
      ...init.headers,
      origin: hub.origin,
      cookie: [...cookies]
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
    },
  });
  answer.headers.getSetCookie().forEach(keepCookie);
  return answer;
}

function keepCookie(setCookie: string): void {
  const [pair] = setCookie.split(';');
  const separator = pair.indexOf('=');
  cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
}

pressUpgradeAsOwner().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

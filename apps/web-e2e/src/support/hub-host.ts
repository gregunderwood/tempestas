/** Where the stack's hub can run: a container like tempestas.app's, or a machine with the hub's package. */
export type HubHost = 'container' | 'machine';

function readAddress(variable: string): string {
  const address = process.env[variable];
  if (!address) {
    throw new Error(
      `${variable} is not set: record hub walkthroughs through tools/hub-e2e-stack.sh`,
    );
  }
  return address;
}

async function post(address: string): Promise<void> {
  const answer = await fetch(address, { method: 'POST' });
  if (!answer.ok) {
    throw new Error(`${address} answered ${answer.status}`);
  }
}

/** Has the stand-in apt source, and its stand-in for GitHub, serve one of the stack's hub releases. */
export function offerHubRelease(release: string): Promise<void> {
  return post(
    `${readAddress('HUB_RELEASE_SOURCE_URL')}/stand-in/serve/${release}`,
  );
}

export interface HubStartOptions {
  /** How often the hub reads its sites' health; left out, the stack's two seconds. */
  siteHealthIntervalSeconds?: number;
}

/** Starts the hub afresh on the host, on the release it first ran, with nothing asked and nothing installed. */
export function startHubOn(
  host: HubHost,
  { siteHealthIntervalSeconds }: HubStartOptions = {},
): Promise<void> {
  const address = new URL(
    `/hosts/${host}`,
    readAddress('HUB_HOST_CONTROL_URL'),
  );
  if (siteHealthIntervalSeconds) {
    address.searchParams.set(
      'siteHealthIntervalSeconds',
      String(siteHealthIntervalSeconds),
    );
  }
  return post(address.href);
}

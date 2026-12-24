/** What a seeded fake leader can be told to report, as apps/hub/src/testing/fake-leader-answers.ts names it. */
export interface FakeLeaderHealthChange {
  productVersion?: string | null;
  availableRelease?: string | null;
  reportedFields?: 'none' | 'hub-contract' | 'hub-contract-and-release';
}

// tools/lib/hub-stack.sh passes the control's address to Playwright.
function controlAddress(): string {
  const address = process.env['HUB_FAKE_LEADER_CONTROL_URL'];
  if (!address) {
    throw new Error(
      'HUB_FAKE_LEADER_CONTROL_URL is not set: record hub walkthroughs through tools/hub-e2e-stack.sh',
    );
  }
  return address;
}

async function sendToControl(
  slug: string,
  action: 'health' | 'stop' | 'start',
  method: 'PUT' | 'POST',
  body?: FakeLeaderHealthChange,
): Promise<void> {
  const answer = await fetch(`${controlAddress()}/leaders/${slug}/${action}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!answer.ok) {
    throw new Error(
      `The fake leader control answered ${answer.status} to ${action} ${slug}`,
    );
  }
}

export function changeLeaderHealth(
  slug: string,
  changes: FakeLeaderHealthChange,
): Promise<void> {
  return sendToControl(slug, 'health', 'PUT', changes);
}

export function stopLeader(slug: string): Promise<void> {
  return sendToControl(slug, 'stop', 'POST');
}

export function startLeader(slug: string): Promise<void> {
  return sendToControl(slug, 'start', 'POST');
}

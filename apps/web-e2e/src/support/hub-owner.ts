import type { APIRequestContext, Browser } from '@playwright/test';

export const VISITOR_EMAIL = 'visitor@example.com';
const HTTP_CONFLICT = 409;

interface SiteAccessEntry {
  site: { slug: string };
  grants: { personId: string; personEmail: string }[];
}

/** Signs the owner in, in a browser of their own, and hands the action their signed-in requests. */
export async function actAsOwner(
  browser: Browser,
  hubAddress: string,
  action: (owner: APIRequestContext) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext({ baseURL: hubAddress });
  try {
    const page = await context.newPage();
    await page.goto('/sign-in');
    await page.getByRole('button', { name: 'Sign in with Google' }).click();
    await page.getByRole('link', { name: /Owen Owner/ }).click();
    await page.waitForURL('**/sites');
    await action(page.request);
  } finally {
    await context.close();
  }
}

/** A change must come from the hub's own page, so each carries its origin. */
function changeHeaders(hubAddress: string): Record<string, string> {
  return { origin: new URL(hubAddress).origin };
}

export async function grantVisitor(
  owner: APIRequestContext,
  hubAddress: string,
  slug: string,
): Promise<void> {
  const granted = await owner.post(`/api/sites/${slug}/grants`, {
    data: { email: VISITOR_EMAIL, role: 'viewer' },
    headers: changeHeaders(hubAddress),
  });
  if (!granted.ok() && granted.status() !== HTTP_CONFLICT) {
    throw new Error(`Granting ${slug} answered ${granted.status()}`);
  }
}

export async function revokeVisitor(
  owner: APIRequestContext,
  hubAddress: string,
  slug: string,
): Promise<void> {
  const access = await owner.get('/api/sites/access');
  const entries = (await access.json()) as SiteAccessEntry[];
  const grant = entries
    .find((entry) => entry.site.slug === slug)
    ?.grants.find((candidate) => candidate.personEmail === VISITOR_EMAIL);
  if (!grant) {
    throw new Error(`${VISITOR_EMAIL} holds no grant on ${slug}`);
  }
  const revoked = await owner.delete(
    `/api/sites/${slug}/grants/${grant.personId}`,
    { headers: changeHeaders(hubAddress) },
  );
  if (!revoked.ok()) {
    throw new Error(`The revoke answered ${revoked.status()}`);
  }
}

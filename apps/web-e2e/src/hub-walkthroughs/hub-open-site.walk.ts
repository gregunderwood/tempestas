import type { Browser, Page } from '@playwright/test';
import {
  caption,
  click,
  emphasis,
  scene,
  type Step,
  type Target,
  waitFor,
} from 'ptah/walkthrough';
import { walkthrough } from '../support/walkthrough';

const HUB_ADDRESS = process.env['HUB_WALKTHROUGH_BASE_URL'] ?? 'http://localhost:4300';
const SITE_SLUG = 'north-greenhouse';
const VISITOR_EMAIL = 'visitor@example.com';
// The fake leader steps CO2 by 3 ppm every three seconds and comes back round every 30.
const HIGHEST_FAKE_CO2 = '839';
const READING_CYCLE_WAIT_MILLISECONDS = 45_000;
const DISCONNECT_WAIT_MILLISECONDS = 15_000;

const signInButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign in with Google' });
const openNorthButton: Target = (page) =>
  page.getByRole('button', { name: 'Open North greenhouse' });
const sitesList: Target = (page) => page.getByRole('list', { name: 'Sites' });
const dashboard: Target = (page) => page.locator('main');
const refusal: Target = (page) => page.locator('mat-card');

function account(name: string): Target {
  return (page) => page.getByRole('link', { name: new RegExp(name) });
}

function signInAs(name: string): Step[] {
  return [
    click(signInButton, { navigates: true }),
    click(account(name), { navigates: true }),
  ];
}

// ptah has no step for acting outside the recorded page, so the target does it once, the first time it is looked up.
function afterDoing(action: (page: Page) => Promise<void>, target: Target): Target {
  let done: Promise<void> | null = null;
  return (page) => {
    // A failure shows as the wait that follows timing out, with this as its cause.
    done ??= action(page).catch((error: unknown) => {
      console.error(`The walkthrough could not act: ${String(error)}`);
    });
    return target(page);
  };
}

let browserForOwner: Browser | null = null;

/** The owner, in a browser of their own, revokes the visitor's grant through the hub's API. */
async function revokeVisitorAsOwner(): Promise<void> {
  if (!browserForOwner) {
    throw new Error('No browser for the owner');
  }
  const context = await browserForOwner.newContext({ baseURL: HUB_ADDRESS });
  try {
    const page = await context.newPage();
    await page.goto('/sign-in');
    await page.getByRole('button', { name: 'Sign in with Google' }).click();
    await page.getByRole('link', { name: /Owen Owner/ }).click();
    await page.waitForURL('**/sites');
    const access = await page.request.get('/api/sites/access');
    const entries = (await access.json()) as {
      site: { slug: string };
      grants: { personId: string; personEmail: string }[];
    }[];
    const grant = entries
      .find((entry) => entry.site.slug === SITE_SLUG)
      ?.grants.find((candidate) => candidate.personEmail === VISITOR_EMAIL);
    if (!grant) {
      throw new Error(`${VISITOR_EMAIL} holds no grant on ${SITE_SLUG}`);
    }
    const revoked = await page.request.delete(
      `/api/sites/${SITE_SLUG}/grants/${grant.personId}`,
      { headers: { origin: new URL(HUB_ADDRESS).origin } },
    );
    if (!revoked.ok()) {
      throw new Error(`The revoke answered ${revoked.status()}`);
    }
  } finally {
    await context.close();
  }
}

walkthrough({
  name: 'hub-open-site',
  title: 'Opening a granted site through the hub, and losing it on revoke',
  startAt: '/sign-in',
  prepare: async ({ browser }) => {
    browserForOwner = browser;
  },
  scenes: [
    scene(
      'Vera opens the north greenhouse',
      'The owner gave her viewer access to this one site.',
      [
        ...signInAs('Vera Visitor'),
        caption('Open is there only because she holds a viewer grant.'),
        emphasis(sitesList),
        click(openNorthButton, { navigates: true }),
      ],
    ),
    scene(
      'She watches it live, at its own address',
      'north-greenhouse has a subdomain of its own, and the readings come over the socket.',
      [
        caption('The real dashboard, through the hub, from the leader.'),
        emphasis(dashboard),
        caption('A new reading arrives every three seconds.'),
        waitFor(dashboard, HIGHEST_FAKE_CO2, {
          timelapse: true,
          timeoutMilliseconds: READING_CYCLE_WAIT_MILLISECONDS,
        }),
      ],
    ),
    scene(
      'The owner revokes her grant while she watches',
      'From another browser, on the access page.',
      [
        caption('The hub closes her socket the moment the revoke is recorded.'),
        waitFor(afterDoing(revokeVisitorAsOwner, dashboard), 'Offline', {
          timeoutMilliseconds: DISCONNECT_WAIT_MILLISECONDS,
        }),
        emphasis(dashboard),
      ],
    ),
    scene(
      'Reloading shows the refusal, not the dashboard',
      'Every request is checked against a live grant.',
      [
        waitFor(
          afterDoing(async (page) => {
            await page.reload();
          }, refusal),
          'You can no longer view this site',
        ),
        caption('Nothing reached the greenhouse: her access ended at the hub.'),
        emphasis(refusal),
      ],
    ),
  ],
});

import {
  caption,
  click,
  emphasis,
  scene,
  type Step,
  type Target,
  waitFor,
} from 'ptah/walkthrough';
import { actAsOwner, grantVisitor, revokeVisitor } from '../support/hub-owner';
import { walkthrough } from '../support/walkthrough';

const HUB_ADDRESS =
  process.env['HUB_WALKTHROUGH_BASE_URL'] ?? 'http://localhost:4300';
const GRANTED_SITES = ['north-greenhouse', 'south-greenhouse'];

const signInButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign in with Google' });
const openNorthButton: Target = (page) =>
  page.getByRole('button', { name: 'Open North greenhouse' });
const sitesList: Target = (page) => page.getByRole('list', { name: 'Sites' });
const sideMenu: Target = (page) =>
  page.getByRole('navigation', { name: 'Main' });
const siteName: Target = (page) => page.locator('.temp-brand');
const hubLinks: Target = (page) =>
  page.getByRole('group', { name: 'Through the hub' });
const southLink: Target = (page) =>
  page
    .getByRole('group', { name: 'Through the hub' })
    .getByRole('link', { name: 'South greenhouse' });
const allSitesLink: Target = (page) =>
  page.getByRole('link', { name: 'All sites' });

function account(name: string): Target {
  return (page) => page.getByRole('link', { name: new RegExp(name) });
}

function signInAs(name: string): Step[] {
  return [
    click(signInButton, { navigates: true }),
    click(account(name), { navigates: true }),
  ];
}

walkthrough({
  name: 'hub-switch-sites',
  title:
    'Moving between sites, and back to the hub, from a site’s own dashboard',
  startAt: '/sign-in',
  prepare: async ({ browser }) => {
    await actAsOwner(browser, HUB_ADDRESS, async (owner) => {
      for (const slug of GRANTED_SITES) {
        await grantVisitor(owner, HUB_ADDRESS, slug);
      }
    });
  },
  // The hub walkthroughs share one stack, and the next one expects Vera to hold no grant.
  cleanUp: async ({ browser }) => {
    await actAsOwner(browser, HUB_ADDRESS, async (owner) => {
      for (const slug of GRANTED_SITES) {
        await revokeVisitor(owner, HUB_ADDRESS, slug);
      }
    });
  },
  scenes: [
    scene(
      'Vera opens the north greenhouse',
      'The owner gave her viewer access to two sites.',
      [
        ...signInAs('Vera Visitor'),
        emphasis(sitesList),
        click(openNorthButton, { navigates: true }),
      ],
    ),
    scene(
      'The dashboard knows the hub is in front of it',
      'It asked the hub once, and only the hub answers.',
      [
        waitFor(siteName, 'North greenhouse'),
        caption('The site’s own name, where the brand was.'),
        emphasis(siteName),
        caption('Her other site, and the way back to the hub.'),
        emphasis(hubLinks),
      ],
    ),
    scene(
      'She switches to the south greenhouse',
      'The switch goes through the hub, which hands her a fresh ticket.',
      [
        click(southLink, { navigates: true }),
        waitFor(siteName, 'South greenhouse'),
        caption(
          'Its own address, and now the north greenhouse is the other site.',
        ),
        emphasis(sideMenu),
      ],
    ),
    scene(
      'All sites takes her back to the hub',
      'No more retyping tempestas.app.',
      [
        click(allSitesLink, { navigates: true }),
        waitFor(sitesList, 'South greenhouse'),
        emphasis(sitesList),
      ],
    ),
  ],
});

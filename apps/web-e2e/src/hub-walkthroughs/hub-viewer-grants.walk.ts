import {
  caption,
  click,
  emphasis,
  scene,
  type Step,
  type Target,
} from 'ptah/walkthrough';
import { walkthrough } from '../support/walkthrough';

const signInButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign in with Google' });
const signOutButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign out' });
const manageAccessLink: Target = (page) =>
  page.getByRole('link', { name: 'Manage access' });
const backToSitesLink: Target = (page) =>
  page.getByRole('link', { name: 'Back to sites' });
const sitesCard: Target = (page) => page.locator('mat-card');

function account(name: string): Target {
  return (page) => page.getByRole('link', { name: new RegExp(name) });
}

function siteCard(displayName: string): Target {
  return (page) =>
    page.locator('mat-card').filter({
      has: page.locator('mat-card-title', { hasText: displayName }),
    });
}

const northPersonSelect: Target = (page) =>
  siteCard('North greenhouse')(page).locator('mat-select');
const northGiveButton: Target = (page) =>
  siteCard('North greenhouse')(page).getByRole('button', {
    name: 'Give viewer access',
  });
const visitorOption: Target = (page) =>
  page.locator('mat-option').filter({ hasText: 'visitor@example.com' });
const revokeVisitorButton: Target = (page) =>
  page.getByRole('button', { name: 'Revoke visitor@example.com' });
const northHistory: Target = (page) =>
  page.getByRole('list', { name: 'History of North greenhouse' });

function signInAs(name: string): Step[] {
  return [
    click(signInButton, { navigates: true }),
    click(account(name), { navigates: true }),
  ];
}

walkthrough({
  name: 'hub-viewer-grants',
  title: 'Giving someone viewer access to one site',
  startAt: '/sign-in',
  scenes: [
    scene(
      'The owner gives viewer access to the north greenhouse',
      'Vera is invited, but nobody has shared a site with her yet.',
      [
        ...signInAs('Owen Owner'),
        caption('The owner sees every site the hub knows.'),
        click(manageAccessLink, { navigates: true }),
        click(northPersonSelect),
        click(visitorOption),
        click(northGiveButton),
        caption('Viewer is the only role there is: nobody can change a site.'),
        emphasis(northHistory),
        click(backToSitesLink, { navigates: true }),
        click(signOutButton, { navigates: true }),
      ],
    ),
    scene(
      'Vera sees the north greenhouse and nothing else',
      'She signs in with the account the owner invited.',
      [
        ...signInAs('Vera Visitor'),
        caption('Only the site she was given, and no way to manage access.'),
        emphasis(sitesCard),
        click(signOutButton, { navigates: true }),
      ],
    ),
    scene(
      'The owner takes it back',
      'One click, recorded with who did it and when.',
      [
        ...signInAs('Owen Owner'),
        click(manageAccessLink, { navigates: true }),
        click(revokeVisitorButton),
        emphasis(northHistory),
        click(backToSitesLink, { navigates: true }),
        click(signOutButton, { navigates: true }),
      ],
    ),
    scene(
      'The north greenhouse is gone on Vera’s next page load',
      'The hub checks her grants on every request.',
      [
        ...signInAs('Vera Visitor'),
        caption('Nothing is shared with her now.'),
        emphasis(sitesCard),
      ],
    ),
  ],
});

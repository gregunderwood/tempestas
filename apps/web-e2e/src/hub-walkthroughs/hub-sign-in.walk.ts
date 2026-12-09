import {
  caption,
  click,
  emphasis,
  scene,
  type Target,
} from '../support/walkthrough/script';
import { walkthrough } from '../support/walkthrough/walkthrough';

const signInButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign in with Google' });
const signOutButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign out' });
const cardTitle: Target = (page) => page.locator('mat-card-title');

function account(name: string): Target {
  return (page) => page.getByRole('link', { name: new RegExp(name) });
}

walkthrough({
  name: 'hub-sign-in',
  title: 'Signing in to the hub',
  startAt: '/sign-in',
  scenes: [
    scene(
      'The owner signs in',
      'With the Google account the hub was set up for.',
      [
        caption('The hub only lets in people its owner has invited.'),
        click(signInButton, { navigates: true }),
        caption(
          'A stand-in for Google, used for development and these recordings.',
        ),
        click(account('Owen Owner'), { navigates: true }),
        caption('Back at the hub, signed in and marked as the owner.'),
        emphasis(cardTitle),
      ],
    ),
    scene(
      'Signing out',
      'The session ends on the hub, not just in the browser.',
      [
        click(signOutButton, { navigates: true }),
        caption('Signed out, back at the sign-in page.'),
      ],
    ),
    scene(
      'Someone who was not invited',
      'Signs in with a real account the owner never invited.',
      [
        click(signInButton, { navigates: true }),
        click(account('Sam Stranger'), { navigates: true }),
        caption('Turned away, and the hub keeps nothing about the account.'),
        emphasis(cardTitle),
      ],
    ),
  ],
});

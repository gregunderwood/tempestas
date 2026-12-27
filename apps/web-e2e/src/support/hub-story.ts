import { click, type Step, type Target } from 'ptah/walkthrough';

const signInButton: Target = (page) =>
  page.getByRole('button', { name: 'Sign in with Google' });

export function signInAs(name: string): Step[] {
  return [
    click(signInButton, { navigates: true }),
    click((page) => page.getByRole('link', { name: new RegExp(name) }), {
      navigates: true,
    }),
  ];
}

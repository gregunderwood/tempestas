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

/** ptah has no step that acts off the page, so the change starts when the recorder first looks for what it changes. */
export function changingFirst(
  change: () => Promise<void>,
  target: Target,
): Target {
  let hasChanged = false;
  return (page) => {
    if (!hasChanged) {
      hasChanged = true;
      void change().catch((error: unknown) =>
        console.error(`The change off the page failed: ${String(error)}`),
      );
    }
    return target(page);
  };
}

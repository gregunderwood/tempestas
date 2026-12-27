import type { Target } from 'ptah/walkthrough';

// ptah has no step that acts off the page, so the change starts when the recorder first looks for what it changes.
export function changingFirst(
  change: () => Promise<unknown>,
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

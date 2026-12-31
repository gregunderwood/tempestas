import { RequestRefusal } from '@tempestas/machine-upgrade';

/** The refusal an action ends in; throws when it was let through. */
export function catchRefusal(action: () => unknown): RequestRefusal {
  try {
    action();
  } catch (error: unknown) {
    return requireRefusal(error);
  }
  throw new Error('It was not refused');
}

export async function catchLaterRefusal(
  action: Promise<unknown>,
): Promise<RequestRefusal> {
  try {
    await action;
  } catch (error: unknown) {
    return requireRefusal(error);
  }
  throw new Error('It was not refused');
}

function requireRefusal(error: unknown): RequestRefusal {
  if (error instanceof RequestRefusal) {
    return error;
  }
  throw error;
}

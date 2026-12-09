export interface HubPerson {
  id: string;
  email: string;
  /** From the identity provider at the last sign-in; null until the person first signs in. */
  displayName: string | null;
  isOwner: boolean;
  invitedAt: string;
  firstSignedInAt: string | null;
}

export interface InvitePersonPayload {
  email: string;
}

export interface HubSessionSummary {
  id: string;
  personEmail: string;
  startedAt: string;
  lastRefreshedAt: string | null;
  userAgent: string | null;
}

export interface HubHealthReport {
  status: 'ok' | 'degraded';
  isDatabaseReachable: boolean;
}

/** Where the callback sends the browser, so hub-web can say what happened. */
export const HUB_PAGE_PATHS = {
  home: '/',
  signIn: '/sign-in',
  refused: '/refused',
} as const;

/** Added to the sign-in page's address when the identity provider's reply could not be trusted. */
export const SIGN_IN_FAILED_QUERY = 'failed';

/** Why the hub turned a verified sign-in away, carried to the refused page in its address. */
export type SignInRefusal =
  'email-unverified' | 'not-invited' | 'account-mismatch';

export const SIGN_IN_REFUSAL_QUERY = 'reason';

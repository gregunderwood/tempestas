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
  sites: '/sites',
  access: '/access',
  signIn: '/sign-in',
  refused: '/refused',
} as const;

/** Added to the sign-in page's address when the identity provider's reply could not be trusted. */
export const SIGN_IN_FAILED_QUERY = 'failed';

/** Why the hub turned a verified sign-in away, carried to the refused page in its address. */
export type SignInRefusal =
  'email-unverified' | 'not-invited' | 'account-mismatch';

export const SIGN_IN_REFUSAL_QUERY = 'reason';

/** The only role a grant may carry until a site's leader checks roles itself. */
export const HUB_SITE_ROLES = ['viewer'] as const;

export type HubSiteRole = (typeof HUB_SITE_ROLES)[number];

/** A site as anyone allowed to see it sees it. */
export interface HubSite {
  slug: string;
  displayName: string;
}

/** A site as its owner manages it. */
export interface HubManagedSite extends HubSite {
  /** The leader's address on the tailnet, which only the hub uses. */
  leaderAddress: string;
}

export interface HubSiteGrant {
  personId: string;
  personEmail: string;
  personDisplayName: string | null;
  role: HubSiteRole;
  grantedAt: string;
  /** Null when the person who granted it no longer exists. */
  grantedByEmail: string | null;
}

export type HubSiteGrantAction = 'granted' | 'revoked';

/** One line of a site's grant history: who changed whose access, and when. */
export interface HubSiteGrantEvent {
  id: string;
  action: HubSiteGrantAction;
  role: HubSiteRole;
  personEmail: string;
  actedByEmail: string | null;
  actedAt: string;
}

export interface HubSiteAccess {
  site: HubManagedSite;
  grants: HubSiteGrant[];
  /** Newest first. */
  history: HubSiteGrantEvent[];
}

export interface GrantSiteAccessPayload {
  email: string;
  role: HubSiteRole;
}

/** A single-use ticket that carries the person to the site's own address. */
export interface HubSiteTicket {
  ticket: string;
}

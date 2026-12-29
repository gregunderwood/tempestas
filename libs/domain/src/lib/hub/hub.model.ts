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
  system: '/system',
  signIn: '/sign-in',
  refused: '/refused',
} as const;

/** Added to the sign-in page's address when the identity provider's reply could not be trusted. */
export const SIGN_IN_FAILED_QUERY = 'failed';

/** Why the hub turned a verified sign-in away, carried to the refused page in its address. */
export type SignInRefusal =
  'email-unverified' | 'not-invited' | 'account-mismatch';

export const SIGN_IN_REFUSAL_QUERY = 'reason';

/** Why a site's subdomain sent the person back to the hub: a hand-off link that no longer works, or access that has ended. */
export type SiteRefusal = 'site-link' | 'site-access';

export type HubRefusal = SignInRefusal | SiteRefusal;

/** On a site's subdomain, the hub's own path that exchanges a ticket for that site's cookie. */
export const SITE_ENTRY_PATH = '/.hub/enter';

export const SITE_TICKET_QUERY = 'ticket';

/** On a site's subdomain, the hub's own path that tells the dashboard it is being viewed through the hub. */
export const SITE_CONTEXT_PATH = '/.hub/context';

/** The hub page that opens a site by name, so a site's dashboard can link to another site without crossing origins. */
export function buildSiteOpenPath(slug: string): string {
  return `${HUB_PAGE_PATHS.sites}/${encodeURIComponent(slug)}/open`;
}

/** The only role a grant may carry until a site's leader checks roles itself. */
export const HUB_SITE_ROLES = ['viewer'] as const;

export type HubSiteRole = (typeof HUB_SITE_ROLES)[number];

/** Whether the hub's last read of a site's health answered: `unchecked` until it has tried once. */
export type HubSiteReach = 'reachable' | 'unreachable' | 'unchecked';

/** What a site's leader said in its health report when the hub last reached it. */
export interface HubSiteStatus {
  reach: HubSiteReach;
  /** As last seen, so stale while the site is unreachable; null when the leader runs from a checkout or was never reached. */
  productVersion: string | null;
  /** The hub–site contract as major.minor; a leader too old to say is read as 1.0. */
  hubContract: string | null;
  /** The newer release the site's apt source offers; null when it offers nothing newer or has not said. */
  availableRelease: string | null;
  /** False when the leader did not say what its apt source offers, because its release predates that or has not read it yet. */
  reportsRelease: boolean;
  lastSeenAt: string | null;
  checkedAt: string | null;
}

/** A site as anyone allowed to see it sees it. */
export interface HubSite {
  slug: string;
  displayName: string;
  /** Only a viewer grant opens a site, the owner's included. */
  hasViewerGrant: boolean;
  status: HubSiteStatus;
}

/** Where hub-web listens for the sites list as the hub's health reads change it. */
export const HUB_LIVE_SOCKET_PATH = '/api/live/';

export const HUB_LIVE_EVENTS = {
  /** The whole list the signed-in person may see, sent on connect and after every change. */
  sites: 'hub:sites',
  /** HubSystemStatus, sent to the owner only, on connect and after every change. */
  system: 'hub:system',
} as const;

/** A site as its owner manages it. */
export interface HubManagedSite extends Omit<
  HubSite,
  'hasViewerGrant' | 'status'
> {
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
  /** The site's own address that redeems the ticket, where the browser goes next. */
  enterUrl: string;
}

/** Another site the person may open, and the hub's address that opens it. */
export interface HubSiteLink {
  slug: string;
  displayName: string;
  openAddress: string;
}

/** What a site's dashboard learns from the hub in front of it: which site this is, and the way back and across. */
export interface HubSiteContext {
  site: Pick<HubSite, 'slug' | 'displayName'>;
  allSitesAddress: string;
  /** Only the sites the person holds a live grant on, this one left out. */
  otherSites: HubSiteLink[];
}

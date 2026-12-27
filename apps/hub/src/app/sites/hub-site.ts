import type {
  HubManagedSite,
  HubSite,
  HubSiteGrant,
  HubSiteGrantEvent,
  HubSiteStatus,
} from '@tempestas/domain';
import type {
  SiteEntity,
  SiteGrantEntity,
  SiteGrantEventEntity,
  SiteHealthEntity,
} from './models';

const UNCHECKED_STATUS: HubSiteStatus = {
  reach: 'unchecked',
  productVersion: null,
  hubContract: null,
  availableRelease: null,
  reportsRelease: false,
  lastSeenAt: null,
  checkedAt: null,
};

export function toHubSite(
  site: SiteEntity,
  hasViewerGrant: boolean,
  health: SiteHealthEntity | undefined,
): HubSite {
  return {
    slug: site.slug,
    displayName: site.displayName,
    hasViewerGrant,
    status: toHubSiteStatus(health),
  };
}

export function toHubSiteStatus(
  health: SiteHealthEntity | undefined,
): HubSiteStatus {
  if (!health) {
    return UNCHECKED_STATUS;
  }
  return {
    reach: health.isReachable ? 'reachable' : 'unreachable',
    productVersion: health.productVersion,
    hubContract: health.hubContract,
    availableRelease: health.availableRelease,
    reportsRelease: health.reportsRelease,
    lastSeenAt: health.lastSeenAt?.toISOString() ?? null,
    checkedAt: health.checkedAt.toISOString(),
  };
}

export function toHubManagedSite(site: SiteEntity): HubManagedSite {
  return {
    slug: site.slug,
    displayName: site.displayName,
    leaderAddress: site.leaderAddress,
  };
}

/** Expects the grant loaded with its person and granter. */
export function toHubSiteGrant(grant: SiteGrantEntity): HubSiteGrant {
  return {
    personId: grant.personId,
    personEmail: grant.person?.email ?? '',
    personDisplayName: grant.person?.displayName ?? null,
    role: grant.role,
    grantedAt: grant.grantedAt.toISOString(),
    grantedByEmail: grant.grantedBy?.email ?? null,
  };
}

/** Expects the event loaded with its person and actor. */
export function toHubSiteGrantEvent(
  event: SiteGrantEventEntity,
): HubSiteGrantEvent {
  return {
    id: event.id,
    action: event.action,
    role: event.role,
    personEmail: event.person?.email ?? '',
    actedByEmail: event.actedBy?.email ?? null,
    actedAt: event.actedAt.toISOString(),
  };
}

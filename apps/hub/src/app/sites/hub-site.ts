import type {
  HubManagedSite,
  HubSite,
  HubSiteGrant,
  HubSiteGrantEvent,
} from '@tempestas/domain';
import type {
  SiteEntity,
  SiteGrantEntity,
  SiteGrantEventEntity,
} from './models';

export function toHubSite(site: SiteEntity, hasViewerGrant: boolean): HubSite {
  return { slug: site.slug, displayName: site.displayName, hasViewerGrant };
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

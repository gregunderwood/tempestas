import {
  buildSiteOpenPath,
  HUB_PAGE_PATHS,
  type HubSiteContext,
  type HubSiteLink,
} from '@tempestas/domain';
import type { SiteEntity } from '../sites/models';

export function buildSiteContext(
  currentSite: SiteEntity,
  grantedSites: SiteEntity[],
  publicOrigin: URL,
): HubSiteContext {
  return {
    site: { slug: currentSite.slug, displayName: currentSite.displayName },
    allSitesAddress: new URL(HUB_PAGE_PATHS.sites, publicOrigin).href,
    otherSites: grantedSites
      .filter((site) => site.id !== currentSite.id)
      .sort((left, right) => left.slug.localeCompare(right.slug))
      .map((site) => buildSiteLink(site, publicOrigin)),
  };
}

function buildSiteLink(site: SiteEntity, publicOrigin: URL): HubSiteLink {
  return {
    slug: site.slug,
    displayName: site.displayName,
    openAddress: new URL(buildSiteOpenPath(site.slug), publicOrigin).href,
  };
}

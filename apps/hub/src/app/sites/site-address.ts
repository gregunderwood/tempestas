import { SITE_ENTRY_PATH, SITE_TICKET_QUERY } from '@tempestas/domain';
import { isDnsLabel } from './site-entry';

const PORT_SEPARATOR = ':';
const LABEL_SEPARATOR = '.';

/** The site a request is for, from its Host header: one DNS label in front of the sites' own host. */
export function readSiteSlug(
  host: string | undefined,
  siteOrigin: URL,
): string | null {
  const hostName = stripPort(host?.trim().toLowerCase() ?? '');
  const parentSuffix = `${LABEL_SEPARATOR}${siteOrigin.hostname}`;
  if (!hostName.endsWith(parentSuffix)) {
    return null;
  }
  const slug = hostName.slice(0, -parentSuffix.length);
  return isDnsLabel(slug) ? slug : null;
}

export function buildSiteOrigin(slug: string, siteOrigin: URL): string {
  const port = siteOrigin.port ? `${PORT_SEPARATOR}${siteOrigin.port}` : '';
  return `${siteOrigin.protocol}//${slug}${LABEL_SEPARATOR}${siteOrigin.hostname}${port}`;
}

export function buildSiteEnterUrl(
  slug: string,
  ticket: string,
  siteOrigin: URL,
): string {
  const enterUrl = new URL(SITE_ENTRY_PATH, buildSiteOrigin(slug, siteOrigin));
  enterUrl.searchParams.set(SITE_TICKET_QUERY, ticket);
  return enterUrl.href;
}

// An IPv6 literal is never a site, so it is left whole and fails the suffix check.
function stripPort(host: string): string {
  const separator = host.lastIndexOf(PORT_SEPARATOR);
  const isBracketed = host.startsWith('[');
  return separator === -1 || isBracketed ? host : host.slice(0, separator);
}

import { isIPv6 } from 'node:net';
import { SITE_ENTRY_PATH, SITE_TICKET_QUERY } from '@tempestas/domain';
import { isDnsLabel } from './site-entry';

const PORT_SEPARATOR = ':';
const LABEL_SEPARATOR = '.';

/** The site a request is for, from its Host header: one DNS label in front of the sites' own host. */
export function readSiteSlug(
  host: string | undefined,
  siteOrigin: URL,
): string | null {
  if (!isUnderSiteOrigin(host, siteOrigin)) {
    return null;
  }
  const slug = readHostName(host).slice(0, -parentSuffixOf(siteOrigin).length);
  return isDnsLabel(slug) ? slug : null;
}

/** Any name below the sites' own host, a site or not; none of them is the hub's own address. */
export function isUnderSiteOrigin(
  host: string | undefined,
  siteOrigin: URL,
): boolean {
  return readHostName(host).endsWith(parentSuffixOf(siteOrigin));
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

/** The Host a leader is asked with: its tailnet address and port, an IPv6 one bracketed. */
export function formatLeaderHost(
  leaderAddress: string,
  leaderPort: number,
): string {
  const host = isIPv6(leaderAddress) ? `[${leaderAddress}]` : leaderAddress;
  return `${host}${PORT_SEPARATOR}${leaderPort}`;
}

function readHostName(host: string | undefined): string {
  return stripPort(host?.trim().toLowerCase() ?? '');
}

function parentSuffixOf(siteOrigin: URL): string {
  return `${LABEL_SEPARATOR}${siteOrigin.hostname}`;
}

// An IPv6 literal is never a site, so it is left whole and fails the suffix check.
function stripPort(host: string): string {
  const separator = host.lastIndexOf(PORT_SEPARATOR);
  const isBracketed = host.startsWith('[');
  return separator === -1 || isBracketed ? host : host.slice(0, separator);
}

import { isIP } from 'node:net';

/** What the owner types to enter a site; the slug becomes the site's subdomain. */
export interface SiteEntry {
  slug: string;
  displayName: string;
  leaderAddress: string;
}

export type SiteEntryProblem =
  'slug-not-a-dns-label' | 'display-name-empty' | 'leader-address-not-a-host';

// One DNS label, so the slug can be a subdomain; the migration checks the same pattern.
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const MAXIMUM_HOST_NAME_LENGTH = 253;

export function findSiteEntryProblem(
  entry: SiteEntry,
): SiteEntryProblem | null {
  if (!isDnsLabel(entry.slug)) {
    return 'slug-not-a-dns-label';
  }
  if (entry.displayName.trim() === '') {
    return 'display-name-empty';
  }
  if (!isHostAddress(entry.leaderAddress)) {
    return 'leader-address-not-a-host';
  }
  return null;
}

export function isDnsLabel(text: string): boolean {
  return DNS_LABEL.test(text);
}

/** An IP address or a host name, such as a MagicDNS name, with no scheme or port. */
function isHostAddress(address: string): boolean {
  if (isIP(address) !== 0) {
    return true;
  }
  const isWithinLength =
    address.length > 0 && address.length <= MAXIMUM_HOST_NAME_LENGTH;
  return isWithinLength && address.toLowerCase().split('.').every(isDnsLabel);
}

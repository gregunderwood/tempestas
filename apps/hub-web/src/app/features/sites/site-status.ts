import { formatDate } from '@angular/common';
import type { HubSiteStatus } from '@tempestas/domain';

export type SiteStatusTone = 'current' | 'behind' | 'unknown' | 'quiet';

export interface SiteStatusLine {
  text: string;
  tone: SiteStatusTone;
}

const SEEN_AT_FORMAT = 'd MMM, HH:mm';
const DATE_LOCALE = 'en-US';
const SEPARATOR = ' · ';

/** One line for the sites list: what the site runs and whether a release waits, or when it was last seen. */
export function describeSiteStatus(status: HubSiteStatus): SiteStatusLine {
  if (status.reach === 'unchecked') {
    return { text: 'Not checked yet', tone: 'unknown' };
  }
  if (status.reach === 'unreachable') {
    return { text: describeQuietSite(status.lastSeenAt), tone: 'quiet' };
  }
  const version = status.productVersion ?? 'Version not known';
  if (status.availableRelease) {
    return {
      text: `${version}${SEPARATOR}${status.availableRelease} available`,
      tone: 'behind',
    };
  }
  if (status.productVersion === null || !status.reportsRelease) {
    return { text: `${version}${SEPARATOR}release unknown`, tone: 'unknown' };
  }
  return { text: `${version}${SEPARATOR}up to date`, tone: 'current' };
}

// A version from before it went quiet would read as what it runs now, so none is shown.
function describeQuietSite(lastSeenAt: string | null): string {
  if (!lastSeenAt) {
    return 'Not reached yet';
  }
  return `Not seen since ${formatDate(lastSeenAt, SEEN_AT_FORMAT, DATE_LOCALE)}`;
}

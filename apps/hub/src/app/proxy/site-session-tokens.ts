import { hasValidSignature, signClaims } from '../common/claim-signatures';

const PART_SEPARATOR = '.';
// Signed in, so a hub access token, signed with the same key, can never pass for a site's.
const PURPOSE = 'site-session';
const PART_COUNT = 4;

/** What a site's cookie says: which hub session it rides on, which one site, and until when. */
export interface SiteSessionClaims {
  sessionId: string;
  siteSlug: string;
  expiresAt: Date;
}

export interface SiteSessionSigning {
  key: Buffer;
  now: Date;
}

export function issueSiteSessionToken(
  claims: SiteSessionClaims,
  key: Buffer,
): string {
  const parts = [claims.sessionId, claims.siteSlug, claims.expiresAt.getTime()];
  const unsigned = parts.join(PART_SEPARATOR);
  return `${unsigned}${PART_SEPARATOR}${signClaims(withPurpose(unsigned), key)}`;
}

export function readSiteSessionToken(
  token: string | undefined,
  signing: SiteSessionSigning,
): SiteSessionClaims | null {
  const parts = token?.split(PART_SEPARATOR) ?? [];
  if (parts.length !== PART_COUNT) {
    return null;
  }
  const [sessionId, siteSlug, expiresAtMilliseconds, signature] = parts;
  const unsigned = [sessionId, siteSlug, expiresAtMilliseconds].join(
    PART_SEPARATOR,
  );
  if (!hasValidSignature(withPurpose(unsigned), signature, signing.key)) {
    return null;
  }
  const expiresAt = new Date(Number(expiresAtMilliseconds));
  return expiresAt > signing.now ? { sessionId, siteSlug, expiresAt } : null;
}

function withPurpose(unsigned: string): string {
  return `${PURPOSE}${PART_SEPARATOR}${unsigned}`;
}

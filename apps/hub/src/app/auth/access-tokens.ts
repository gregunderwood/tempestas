import { hasValidSignature, signClaims } from '../common/claim-signatures';
const PART_SEPARATOR = '.';
const PART_COUNT = 3;

export interface AccessTokenSigning {
  key: Buffer;
  now: Date;
}

export function issueAccessToken(
  sessionId: string,
  expiresAt: Date,
  signing: Pick<AccessTokenSigning, 'key'>,
): string {
  const claims = `${sessionId}${PART_SEPARATOR}${expiresAt.getTime()}`;
  return `${claims}${PART_SEPARATOR}${signClaims(claims, signing.key)}`;
}

export function readSessionIdFrom(
  accessToken: string | undefined,
  signing: AccessTokenSigning,
): string | null {
  const parts = accessToken?.split(PART_SEPARATOR) ?? [];
  if (parts.length !== PART_COUNT) {
    return null;
  }
  const [sessionId, expiresAtMilliseconds, signature] = parts;
  const claims = `${sessionId}${PART_SEPARATOR}${expiresAtMilliseconds}`;
  if (!hasValidSignature(claims, signature, signing.key)) {
    return null;
  }
  const isExpired = Number(expiresAtMilliseconds) <= signing.now.getTime();
  return isExpired ? null : sessionId;
}

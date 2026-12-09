import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_ALGORITHM = 'sha256';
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
  return `${claims}${PART_SEPARATOR}${sign(claims, signing.key)}`;
}

/** The session the token names, or null when it is forged, malformed or expired. */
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
  if (!isSignatureValid(claims, signature, signing.key)) {
    return null;
  }
  const isExpired = Number(expiresAtMilliseconds) <= signing.now.getTime();
  return isExpired ? null : sessionId;
}

function sign(claims: string, key: Buffer): string {
  return createHmac(SIGNATURE_ALGORITHM, key)
    .update(claims)
    .digest('base64url');
}

function isSignatureValid(
  claims: string,
  presentedSignature: string,
  key: Buffer,
): boolean {
  const expected = Buffer.from(sign(claims, key));
  const presented = Buffer.from(presentedSignature);
  return (
    expected.length === presented.length && timingSafeEqual(expected, presented)
  );
}

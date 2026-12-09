import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_ALGORITHM = 'sha256';

export function signClaims(claims: string, key: Buffer): string {
  return createHmac(SIGNATURE_ALGORITHM, key)
    .update(claims)
    .digest('base64url');
}

export function hasValidSignature(
  claims: string,
  presentedSignature: string,
  key: Buffer,
): boolean {
  const expected = Buffer.from(signClaims(claims, key));
  const presented = Buffer.from(presentedSignature);
  return (
    expected.length === presented.length && timingSafeEqual(expected, presented)
  );
}

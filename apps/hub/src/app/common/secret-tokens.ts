import { createHash, randomBytes } from 'node:crypto';

const SECRET_TOKEN_BYTES = 32;

export function generateSecretToken(): string {
  return randomBytes(SECRET_TOKEN_BYTES).toString('base64url');
}

/** Only the hash is stored, so a copy of the database cannot be replayed as a token. */
export function hashSecretToken(secretToken: string): string {
  return createHash('sha256').update(secretToken).digest('hex');
}

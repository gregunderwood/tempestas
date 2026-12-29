import { createHash, randomInt } from 'node:crypto';

// Crockford's base 32: no I, L, O or U, so a code read off a screen is typed right.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
// 60 bits: the kept digest cannot be searched for its code while the code still works.
const CODE_CHARACTER_COUNT = 12;
const CODE_GROUP_PATTERN = /.{4}(?=.)/g;
const CODE_SEPARATORS = /[\s-]/g;
const DIGEST_ALGORITHM = 'sha256';

export function generateJoinCode(): string {
  const characters = Array.from(
    { length: CODE_CHARACTER_COUNT },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  );
  return characters.join('').replace(CODE_GROUP_PATTERN, '$&-');
}

/** What is kept of a code; its case and separators do not matter. */
export function hashJoinCode(code: string): string {
  const typedCode = code.toUpperCase().replace(CODE_SEPARATORS, '');
  return createHash(DIGEST_ALGORITHM).update(typedCode).digest('hex');
}

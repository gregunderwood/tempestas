import { createHash } from 'node:crypto';

export type Stanza = ReadonlyMap<string, string>;

/** Signed index files the machine's source serves, as apt reads them. */
export const SIGNED_RELEASE_FILE = 'InRelease';
export const PACKAGES_FILE = 'Packages';

export class IndexProblem extends Error {}

/** Deb822 stanzas: blank lines between them, a continuation line starting with a space or tab. */
export function parseStanzas(text: string): Stanza[] {
  return text
    .split(/\n[ \t]*\n/)
    .map(parseStanza)
    .filter((stanza) => stanza.size > 0);
}

function parseStanza(block: string): Stanza {
  const stanza = new Map<string, string>();
  let fieldName: string | null = null;
  for (const line of block.split('\n')) {
    if (/^[ \t]/.test(line) && fieldName) {
      stanza.set(fieldName, `${stanza.get(fieldName)}\n${line.trim()}`);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0 || line.startsWith('#')) {
      continue;
    }
    fieldName = line.slice(0, colon).trim();
    stanza.set(fieldName, line.slice(colon + 1).trim());
  }
  return stanza;
}

/** Throws unless the signed Release lists exactly these bytes under the name. */
export function requireListedBytes(
  releaseText: string,
  listedName: string,
  content: Buffer,
): void {
  const listed = findListedHash(releaseText, listedName);
  const actualHash = createHash('sha256').update(content).digest('hex');
  if (content.length !== listed.size || actualHash !== listed.sha256) {
    throw new IndexProblem(
      `${listedName} does not match the hash the signed Release gives for it.`,
    );
  }
}

function findListedHash(
  releaseText: string,
  listedName: string,
): { sha256: string; size: number } {
  for (const stanza of parseStanzas(releaseText)) {
    for (const line of (stanza.get('SHA256') ?? '').split('\n')) {
      const [sha256, size, name] = line.trim().split(/\s+/);
      if (name === listedName && sha256 && size) {
        return { sha256, size: Number(size) };
      }
    }
  }
  throw new IndexProblem(`the signed Release does not list ${listedName}.`);
}

export function readReleaseDate(releaseText: string): Date {
  const statedDate = parseStanzas(releaseText)[0]?.get('Date');
  const date = statedDate ? new Date(statedDate) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new IndexProblem('the signed Release gives no date it was made.');
  }
  return date;
}

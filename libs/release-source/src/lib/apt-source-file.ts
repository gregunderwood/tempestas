import { parseStanzas } from './apt-index';

/** The first deb URI of a deb822 .sources file, ending in a slash; null when it names none. */
export function readSourceUri(sourceText: string): string | null {
  for (const stanza of parseStanzas(sourceText)) {
    const types = (stanza.get('Types') ?? '').split(/\s+/);
    const [uri] = (stanza.get('URIs') ?? '').split(/\s+/).filter(Boolean);
    if (types.includes('deb') && uri) {
      return uri.endsWith('/') ? uri : `${uri}/`;
    }
  }
  return null;
}

const RELEASE_FOLDER = 'release/';

/** The mirror's own address, where it serves its records beside release/; null for a source that is not a tempestas mirror's. */
export function findMirrorRoot(sourceUri: string): string | null {
  return sourceUri.endsWith(`/${RELEASE_FOLDER}`)
    ? sourceUri.slice(0, -RELEASE_FOLDER.length)
    : null;
}

/** The address of the tempestas mirror a .sources file reads releases from, ending in a slash; null when it names none. */
export function readMirrorRoot(sourceText: string): string | null {
  const sourceUri = readSourceUri(sourceText);
  const mirrorRoot = sourceUri ? findMirrorRoot(sourceUri) : null;
  return mirrorRoot && URL.canParse(mirrorRoot) ? mirrorRoot : null;
}

/** The host of the tempestas mirror a .sources file reads releases from; null when it names none. */
export function readMirrorHost(sourceText: string): string | null {
  const mirrorRoot = readMirrorRoot(sourceText);
  return mirrorRoot === null
    ? null
    : new URL(mirrorRoot).hostname.replace(/^\[(.*)\]$/, '$1');
}

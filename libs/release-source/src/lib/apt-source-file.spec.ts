import { readMirrorHost, readMirrorRoot } from './apt-source-file';

function sourceReading(uri: string): string {
  return `Types: deb\nURIs: ${uri}\nSuites: ./\nSigned-By: /usr/share/keyrings/tempestas-archive-keyring.gpg\n`;
}

describe('readMirrorHost', () => {
  it.each([
    ['an address', 'http://127.0.0.1:8642/release/', '127.0.0.1'],
    ['a name', 'http://leader:8642/release/', 'leader'],
    [
      'an IPv6 address, without its brackets',
      'http://[::1]:8642/release/',
      '::1',
    ],
    ['a URI with no closing slash', 'http://leader:8642/release', 'leader'],
  ])('reads the host of a mirror named by %s', (_description, uri, host) => {
    expect(readMirrorHost(sourceReading(uri))).toBe(host);
  });

  it('reads the first deb stanza, past a deb-src one', () => {
    const sourceText = `Types: deb-src\nURIs: http://elsewhere/release/\nSuites: ./\n\n${sourceReading('http://leader:8642/release/')}`;

    expect(readMirrorHost(sourceText)).toBe('leader');
  });

  it.each([
    [
      'a source that is not a tempestas mirror’s',
      sourceReading('http://deb.debian.org/debian/'),
    ],
    [
      'a URI that cannot be read',
      sourceReading('http://[not-an-address/release/'),
    ],
    ['a source with no URIs', 'Types: deb\nSuites: ./\n'],
    ['an empty file', ''],
  ])('names no mirror for %s', (_description, sourceText) => {
    expect(readMirrorHost(sourceText)).toBeNull();
  });
});

describe('readMirrorRoot', () => {
  it('reads the mirror’s address with its port, without the release folder', () => {
    expect(readMirrorRoot(sourceReading('http://leader:8642/release/'))).toBe(
      'http://leader:8642/',
    );
  });

  it('names no mirror for a source that is not a tempestas mirror’s', () => {
    expect(
      readMirrorRoot(sourceReading('http://deb.debian.org/debian/')),
    ).toBeNull();
  });
});

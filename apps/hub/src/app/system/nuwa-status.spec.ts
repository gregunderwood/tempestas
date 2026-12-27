import { parseNuwaStatus, readNuwaRequest, toReleaseTag } from './nuwa-status';

const UPDATED_AT = '2026-12-26T16:00:05Z';

function nuwaStatus(overrides: object = {}): string {
  return JSON.stringify({
    requested: 'v0.6.0',
    previous: 'v0.5.0',
    state: 'releasing',
    reason: 'Backing up, migrating and starting v0.6.0.',
    updatedAt: UPDATED_AT,
    ...overrides,
  });
}

describe('parseNuwaStatus', () => {
  it.each([
    ['releasing', 'installing'],
    ['released', 'installed'],
    ['rolled-back', 'rolled-back'],
    ['refused', 'refused'],
    ['failed', 'failed'],
  ])('reads %s as %s', (state, expected) => {
    expect(parseNuwaStatus(nuwaStatus({ state }))?.state).toBe(expected);
  });

  it('speaks of releases without the v their tags carry', () => {
    expect(parseNuwaStatus(nuwaStatus({ state: 'released' }))).toMatchObject({
      request: null,
      release: '0.6.0',
      updatedAt: UPDATED_AT,
      packages: [
        {
          package: 'tempestas-hub',
          previousVersion: '0.5.0',
          version: '0.6.0',
          installedVersion: '0.6.0',
        },
      ],
    });
  });

  it('knows no earlier release when the host ran a commit’s images', () => {
    const outcome = parseNuwaStatus(nuwaStatus({ previous: '8fe795f1c2' }));

    expect(outcome?.packages[0].previousVersion).toBeNull();
  });

  it.each([
    ['not JSON', 'half a fi'],
    ['a state it does not know', nuwaStatus({ state: 'dreaming' })],
    ['a request nuwa could not read', nuwaStatus({ requested: '' })],
    ['no time', nuwaStatus({ updatedAt: null })],
  ])('reads nothing from %s', (_case, text) => {
    expect(parseNuwaStatus(text)).toBeNull();
  });
});

describe('the request line', () => {
  it('names the tag, and reads back as the release', () => {
    expect(toReleaseTag('0.6.0')).toBe('v0.6.0');
    expect(readNuwaRequest(`${toReleaseTag('0.6.0-rc.1')}\n`)).toBe(
      '0.6.0-rc.1',
    );
    expect(readNuwaRequest('0.6.0\n')).toBeNull();
  });
});

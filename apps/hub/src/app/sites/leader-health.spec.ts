import { readLeaderHealth } from './leader-health';

const CURRENT_REPORT = {
  status: 'ok',
  productVersion: '0.3.0',
  hubContract: '1.1',
  release: {
    runningVersion: '0.3.0',
    available: { version: '0.4.0', signedAt: '2026-12-20T18:00:00.000Z' },
    isNewerAvailable: true,
  },
};

describe('readLeaderHealth', () => {
  it('keeps the version, the contract and the newer release a leader reports', () => {
    expect(readLeaderHealth(CURRENT_REPORT)).toEqual({
      productVersion: '0.3.0',
      hubContract: '1.1',
      availableRelease: '0.4.0',
      reportsRelease: true,
    });
  });

  it('knows a leader is up to date when its source offers only what it runs', () => {
    expect(
      readLeaderHealth({
        ...CURRENT_REPORT,
        release: { ...CURRENT_REPORT.release, isNewerAvailable: false },
      }),
    ).toMatchObject({ availableRelease: null, reportsRelease: true });
  });

  it('knows no release while the leader has not read its source', () => {
    expect(
      readLeaderHealth({ ...CURRENT_REPORT, release: null }),
    ).toMatchObject({ availableRelease: null, reportsRelease: false });
    expect(
      readLeaderHealth({
        ...CURRENT_REPORT,
        release: { available: null, isNewerAvailable: false },
      }),
    ).toMatchObject({ availableRelease: null, reportsRelease: false });
  });

  it('reads a leader from before the contract was numbered as 1.0', () => {
    expect(readLeaderHealth({ status: 'ok', productVersion: '0.2.0' })).toEqual(
      {
        productVersion: '0.2.0',
        hubContract: '1.0',
        availableRelease: null,
        reportsRelease: false,
      },
    );
  });

  it('keeps a leader run from a checkout, which has no version', () => {
    expect(
      readLeaderHealth({ ...CURRENT_REPORT, productVersion: null }),
    ).toMatchObject({ productVersion: null });
  });

  it.each([
    ['nothing', null],
    ['a list', []],
    ['text', 'ok'],
    ['a contract that is not major.minor', { hubContract: 'one' }],
    ['a contract that is not text', { hubContract: 1.1 }],
  ])('refuses %s as a health report', (_case, body) => {
    expect(readLeaderHealth(body)).toBeNull();
  });

  it('drops a version that could not be a release version, rather than showing it', () => {
    const reading = readLeaderHealth({
      ...CURRENT_REPORT,
      productVersion: '<script>alert(1)</script>',
      release: {
        available: { version: 'x'.repeat(65) },
        isNewerAvailable: true,
      },
    });
    expect(reading).toEqual({
      productVersion: null,
      hubContract: '1.1',
      availableRelease: null,
      reportsRelease: false,
    });
  });
});

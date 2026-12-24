import { parseUpgradeOutcome } from './upgrade-outcome';

describe('parseUpgradeOutcome', () => {
  it('reads a release request’s packages, each with the version it had, the release’s and the installed one', () => {
    const outcome = parseUpgradeOutcome(
      JSON.stringify({
        request: 'system-7',
        release: '0.5.0',
        state: 'installed',
        reason: '',
        packages: [
          {
            package: 'tempestas-server',
            previousVersion: '0.4.0',
            version: '0.5.0',
            installedVersion: '0.5.0',
          },
          {
            package: 'tempestas-mirror',
            previousVersion: '',
            version: '0.5.0',
            installedVersion: '',
          },
          { previousVersion: '1.0.0' },
          'tempestas-agent',
        ],
        updatedAt: '2026-12-23T20:01:00Z',
      }),
    );

    expect(outcome?.packages).toEqual([
      {
        package: 'tempestas-server',
        previousVersion: '0.4.0',
        version: '0.5.0',
        installedVersion: '0.5.0',
      },
      {
        package: 'tempestas-mirror',
        previousVersion: null,
        version: '0.5.0',
        installedVersion: null,
      },
    ]);
  });

  it('gives a single package request no packages', () => {
    const outcome = parseUpgradeOutcome(
      JSON.stringify({
        request: 'nodes-page-42',
        package: 'tempestas-agent',
        version: '1.6.0',
        state: 'installed',
        reason: '',
        updatedAt: '2026-12-07T06:45:26Z',
      }),
    );

    expect(outcome?.packages).toEqual([]);
    expect(outcome?.package).toBe('tempestas-agent');
  });
});

import type { HubSiteStatus } from '@tempestas/domain';
import { describeSiteStatus } from './site-status';

const SEEN_AT = '2026-12-23T09:05:00.000Z';

function statusWith(overrides: Partial<HubSiteStatus>): HubSiteStatus {
  return {
    reach: 'reachable',
    productVersion: '0.3.0',
    hubContract: '1.1',
    availableRelease: null,
    reportsRelease: true,
    lastSeenAt: SEEN_AT,
    checkedAt: SEEN_AT,
    ...overrides,
  };
}

describe('describeSiteStatus', () => {
  it('names the release waiting for a site a release behind', () => {
    expect(
      describeSiteStatus(statusWith({ availableRelease: '0.4.0' })),
    ).toEqual({ text: '0.3.0 · 0.4.0 available', tone: 'behind' });
  });

  it('says a site is up to date when its source offers nothing newer', () => {
    expect(describeSiteStatus(statusWith({}))).toEqual({
      text: '0.3.0 · up to date',
      tone: 'current',
    });
  });

  it('does not guess for a leader too old to say what its source offers', () => {
    expect(
      describeSiteStatus(
        statusWith({ hubContract: '1.0', reportsRelease: false }),
      ),
    ).toEqual({ text: '0.3.0 · release unknown', tone: 'unknown' });
  });

  it('does not call a leader with no version up to date, as one run from a checkout', () => {
    expect(describeSiteStatus(statusWith({ productVersion: null }))).toEqual({
      text: 'Version not known · release unknown',
      tone: 'unknown',
    });
  });

  it('gives a site the hub cannot reach the time it was last seen, and no version', () => {
    const line = describeSiteStatus(
      statusWith({ reach: 'unreachable', availableRelease: '0.4.0' }),
    );
    expect(line.tone).toBe('quiet');
    expect(line.text).toMatch(/^Not seen since 23 Dec, \d\d:05$/);
    expect(line.text).not.toContain('0.3.0');
  });

  it('tells a site never reached from one not checked yet', () => {
    expect(
      describeSiteStatus(statusWith({ reach: 'unreachable', lastSeenAt: null }))
        .text,
    ).toBe('Not reached yet');
    expect(describeSiteStatus(statusWith({ reach: 'unchecked' })).text).toBe(
      'Not checked yet',
    );
  });
});

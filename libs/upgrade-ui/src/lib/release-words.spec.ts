import type { MirrorSync } from '@tempestas/domain';
import { isSyncAwaited, readNotesBody } from './release-words';

const REQUESTED_AT = Date.parse('2026-12-26T16:00:00.700Z');

function syncedAt(attemptedAt: string): MirrorSync {
  return { outcome: 'synced', message: '', attemptedAt, lastSyncedAt: null };
}

describe('isSyncAwaited', () => {
  it('waits for nothing before a Sync now', () => {
    expect(isSyncAwaited(null, null)).toBe(false);
  });

  it('waits until the mirror records a sync from the request’s second or later', () => {
    expect(isSyncAwaited(REQUESTED_AT, null)).toBe(true);
    expect(isSyncAwaited(REQUESTED_AT, syncedAt('2026-12-26T15:59:59Z'))).toBe(
      true,
    );
    expect(isSyncAwaited(REQUESTED_AT, syncedAt('2026-12-26T16:00:00Z'))).toBe(
      false,
    );
  });
});

describe('readNotesBody', () => {
  it('drops only an opening heading that repeats the release', () => {
    expect(readNotesBody('## tempestas 0.6.0\n\nFaster.', '0.6.0')).toBe(
      'Faster.',
    );
    expect(readNotesBody('## Fixes\n\nFaster.', '0.6.0')).toBe(
      '## Fixes\n\nFaster.',
    );
  });
});

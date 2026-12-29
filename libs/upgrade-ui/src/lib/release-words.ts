import type { MirrorSync } from '@tempestas/domain';

export const PACKAGES_ROLLBACK_ADDRESS =
  'https://github.com/gregunderwood/tempestas/blob/main/docs/Infrastructure/Packages.md#updating-it';

export const CHECKOUT_BUILD_WORDS = 'not known: a build from a checkout';

const MIRROR_OUTCOME_WORDS: Readonly<Record<MirrorSync['outcome'], string>> = {
  synced: 'Synced',
  failed: 'Sync failed',
  refused: 'Sync refused',
};

const MILLISECONDS_PER_SECOND = 1000;

export function describeMirrorOutcome(sync: MirrorSync): string {
  return MIRROR_OUTCOME_WORDS[sync.outcome];
}

// The notes come as GitHub wrote them, opening with a heading that repeats the release the card already names.
const LEADING_HEADING = /^\s*#{1,6}\s+[^\n]*\n+/;

export function readNotesBody(notes: string, version: string): string {
  const heading = LEADING_HEADING.exec(notes)?.[0];
  return heading?.includes(version) ? notes.slice(heading.length) : notes;
}

/** Whether the mirror has yet to record a sync since the request; it records whole seconds, so one in the request's own second counts. */
export function isSyncAwaited(
  requestedAt: number | null,
  mirrorSync: MirrorSync | null,
): boolean {
  if (requestedAt === null) return false;
  return (
    !mirrorSync ||
    Date.parse(mirrorSync.attemptedAt) < floorToSecond(requestedAt)
  );
}

function floorToSecond(milliseconds: number): number {
  return (
    Math.floor(milliseconds / MILLISECONDS_PER_SECOND) * MILLISECONDS_PER_SECOND
  );
}

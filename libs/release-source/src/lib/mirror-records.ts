import type { MirrorSync, MirrorSyncOutcome } from '@tempestas/domain';

const MIRROR_SYNC_OUTCOMES: readonly MirrorSyncOutcome[] = [
  'synced',
  'failed',
  'refused',
];

/** The mirror's sync-status.json, or null when it is not one. */
export function parseMirrorSync(text: string): MirrorSync | null {
  const record = parseObject(text);
  if (
    !record ||
    !isMirrorSyncOutcome(record['outcome']) ||
    typeof record['message'] !== 'string' ||
    typeof record['attemptedAt'] !== 'string' ||
    !isTextOrNull(record['lastSyncedAt'])
  ) {
    return null;
  }
  return {
    outcome: record['outcome'],
    message: record['message'],
    attemptedAt: record['attemptedAt'],
    lastSyncedAt: record['lastSyncedAt'],
  };
}

/** The notes in the mirror's release-notes.json, only when they are for this release's tag. */
export function parseReleaseNotes(text: string, tag: string): string | null {
  const record = parseObject(text);
  if (!record || record['tag'] !== tag || typeof record['notes'] !== 'string') {
    return null;
  }
  return record['notes'];
}

export function parseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function isMirrorSyncOutcome(value: unknown): value is MirrorSyncOutcome {
  return MIRROR_SYNC_OUTCOMES.includes(value as MirrorSyncOutcome);
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

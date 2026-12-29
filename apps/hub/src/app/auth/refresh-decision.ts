import type { RefreshTokenEntity, SessionEntity } from './models';

export type RefreshOutcome = 'rotate' | 'session-ended' | 'token-reused';

export function decideRefresh(
  presentedToken: RefreshTokenEntity | null,
  session: SessionEntity | null,
  now: Date,
): RefreshOutcome {
  if (!presentedToken || !session || session.endedAt) {
    return 'session-ended';
  }
  if (presentedToken.expiresAt <= now) {
    return 'session-ended';
  }
  // A used token coming back means someone else holds a copy of it.
  if (presentedToken.usedAt) {
    return 'token-reused';
  }
  return 'rotate';
}

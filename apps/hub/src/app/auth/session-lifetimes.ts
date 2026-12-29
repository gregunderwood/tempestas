import {
  MILLISECONDS_PER_DAY,
  MILLISECONDS_PER_MINUTE,
} from '../common/time-units';

export const ACCESS_TOKEN_LIFETIME_MS = 15 * MILLISECONDS_PER_MINUTE;
export const REFRESH_TOKEN_LIFETIME_MS = 14 * MILLISECONDS_PER_DAY;

export interface IssuedSession {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
}

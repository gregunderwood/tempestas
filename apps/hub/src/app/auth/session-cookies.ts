import type { CookieOptions, Request, Response } from 'express';
import { SIGN_IN_ATTEMPT_LIFETIME_MS } from './sign-in-attempts.service';
import {
  ACCESS_TOKEN_LIFETIME_MS,
  type IssuedSession,
  REFRESH_TOKEN_LIFETIME_MS,
} from './session-lifetimes';

// __Host- names cannot be set by a site's subdomain, so a proxied page cannot plant one.
export const ACCESS_COOKIE = '__Host-hub_access';
export const REFRESH_COOKIE = '__Host-hub_refresh';
export const SIGN_IN_STATE_COOKIE = '__Host-hub_sign_in';

const HOST_ONLY_COOKIE: CookieOptions = {
  httpOnly: true,
  secure: true,
  path: '/',
};
const ACCESS_COOKIE_OPTIONS: CookieOptions = {
  ...HOST_ONLY_COOKIE,
  sameSite: 'lax',
};
const REFRESH_COOKIE_OPTIONS: CookieOptions = {
  ...HOST_ONLY_COOKIE,
  sameSite: 'strict',
};
// Lax, because the provider sends the browser back with a cross-site top-level redirect.
const SIGN_IN_STATE_COOKIE_OPTIONS: CookieOptions = {
  ...HOST_ONLY_COOKIE,
  sameSite: 'lax',
};

export function setSessionCookies(
  response: Response,
  session: IssuedSession,
): void {
  response.cookie(ACCESS_COOKIE, session.accessToken, {
    ...ACCESS_COOKIE_OPTIONS,
    maxAge: ACCESS_TOKEN_LIFETIME_MS,
  });
  response.cookie(REFRESH_COOKIE, session.refreshToken, {
    ...REFRESH_COOKIE_OPTIONS,
    maxAge: REFRESH_TOKEN_LIFETIME_MS,
  });
}

export function clearSessionCookies(response: Response): void {
  response.clearCookie(ACCESS_COOKIE, ACCESS_COOKIE_OPTIONS);
  response.clearCookie(REFRESH_COOKIE, REFRESH_COOKIE_OPTIONS);
}

export function setSignInStateCookie(response: Response, state: string): void {
  response.cookie(SIGN_IN_STATE_COOKIE, state, {
    ...SIGN_IN_STATE_COOKIE_OPTIONS,
    maxAge: SIGN_IN_ATTEMPT_LIFETIME_MS,
  });
}

export function clearSignInStateCookie(response: Response): void {
  response.clearCookie(SIGN_IN_STATE_COOKIE, SIGN_IN_STATE_COOKIE_OPTIONS);
}

export function readCookie(request: Request, name: string): string | undefined {
  const cookies: Record<string, unknown> = request.cookies ?? {};
  const value = cookies[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

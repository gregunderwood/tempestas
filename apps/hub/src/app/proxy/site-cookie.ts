import type { CookieOptions } from 'express';
import { MILLISECONDS_PER_MINUTE } from '../common/time-units';

// __Host- makes the browser keep it to the one subdomain that set it: Secure, Path=/ and no Domain.
export const SITE_COOKIE = '__Host-hub_site';

// A working day of watching; then the person opens the site again from the hub.
export const SITE_SESSION_LIFETIME_MS = 12 * 60 * MILLISECONDS_PER_MINUTE;

export const SITE_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
};

const COOKIE_SEPARATOR = ';';
const NAME_VALUE_SEPARATOR = '=';

/** Read from the raw header, since a WebSocket upgrade never passes through Express's cookie parser. */
export function readCookieFromHeader(
  header: string | undefined,
  name: string,
): string | undefined {
  for (const pair of header?.split(COOKIE_SEPARATOR) ?? []) {
    const separator = pair.indexOf(NAME_VALUE_SEPARATOR);
    const isNamed =
      separator !== -1 && pair.slice(0, separator).trim() === name;
    const value = isNamed ? pair.slice(separator + 1).trim() : '';
    if (value !== '') {
      return value;
    }
  }
  return undefined;
}

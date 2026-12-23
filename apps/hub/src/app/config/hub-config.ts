import type { ReadSetting } from '../common/postgres-connection';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';

const DEFAULT_PORT = 7100;
// The port every leader serves its dashboard and API on.
const DEFAULT_LEADER_PORT = 7000;
const MINIMUM_SESSION_KEY_BYTES = 32;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const CALLBACK_PATH = '/api/auth/callback';
const MAXIMUM_PORT = 65_535;
const DEFAULT_SITE_HEALTH_INTERVAL_SECONDS = 180;
const DEFAULT_SITE_HEALTH_TIMEOUT_SECONDS = 5;
// A packaged hub has nothing in front of it, so only a proxy on this machine may name the visitor.
const DEFAULT_TRUSTED_PROXIES = 'loopback';

export interface HubConfig {
  port: number;
  publicOrigin: URL;
  /** Each site is served at its slug as a subdomain of this origin's host, with its scheme and port. */
  siteOrigin: URL;
  /** Where the hub reaches a site's leader, at the address the owner entered. */
  leaderPort: number;
  /** How often the hub reads every site's health; the e2e stack shortens it to see a change within seconds. */
  siteHealthIntervalMs: number;
  /** How long one health read may take before the site counts as unreachable. */
  siteHealthTimeoutMs: number;
  callbackUrl: URL;
  ownerEmail: string;
  sessionKey: Buffer;
  issuerUrl: URL;
  clientId: string;
  clientSecret: string;
  /** The proxies whose X-Forwarded-For names the visitor, in Express's `trust proxy` form. */
  trustedProxies: string;
  /** Only an issuer on this machine, such as the fake one, may be reached over plain HTTP. */
  isInsecureIssuerAllowed: boolean;
}

export class HubConfigError extends Error {}

export function readHubConfig(readSetting: ReadSetting): HubConfig {
  const publicOrigin = readOrigin(readSetting, 'HUB_PUBLIC_ORIGIN');
  const issuerUrl = readUrl(readSetting, 'OIDC_ISSUER_URL');
  return {
    port: Number(readSetting('PORT') ?? DEFAULT_PORT),
    publicOrigin,
    siteOrigin: readSetting('HUB_SITE_ORIGIN')?.trim()
      ? readOrigin(readSetting, 'HUB_SITE_ORIGIN')
      : publicOrigin,
    leaderPort: readPort(readSetting, 'HUB_LEADER_PORT', DEFAULT_LEADER_PORT),
    siteHealthIntervalMs:
      readPositiveSeconds(
        readSetting,
        'HUB_SITE_HEALTH_INTERVAL_SECONDS',
        DEFAULT_SITE_HEALTH_INTERVAL_SECONDS,
      ) * MILLISECONDS_PER_SECOND,
    siteHealthTimeoutMs:
      readPositiveSeconds(
        readSetting,
        'HUB_SITE_HEALTH_TIMEOUT_SECONDS',
        DEFAULT_SITE_HEALTH_TIMEOUT_SECONDS,
      ) * MILLISECONDS_PER_SECOND,
    callbackUrl: new URL(CALLBACK_PATH, publicOrigin),
    ownerEmail: normalizeEmail(readRequired(readSetting, 'HUB_OWNER_EMAIL')),
    sessionKey: readSessionKey(readSetting),
    issuerUrl,
    clientId: readRequired(readSetting, 'OIDC_CLIENT_ID'),
    clientSecret: readRequired(readSetting, 'OIDC_CLIENT_SECRET'),
    trustedProxies:
      readSetting('HUB_TRUSTED_PROXIES')?.trim() || DEFAULT_TRUSTED_PROXIES,
    isInsecureIssuerAllowed: isOnThisMachine(issuerUrl),
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function readRequired(readSetting: ReadSetting, name: string): string {
  const value = readSetting(name)?.trim();
  if (!value) {
    throw new HubConfigError(`${name} is not set`);
  }
  return value;
}

function readPort(
  readSetting: ReadSetting,
  name: string,
  fallback: number,
): number {
  const value = readSetting(name)?.trim();
  if (!value) {
    return fallback;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > MAXIMUM_PORT) {
    throw new HubConfigError(`${name} is not a port: ${value}`);
  }
  return port;
}

function readPositiveSeconds(
  readSetting: ReadSetting,
  name: string,
  fallback: number,
): number {
  const value = readSetting(name)?.trim();
  if (!value) {
    return fallback;
  }
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new HubConfigError(
      `${name} is not a positive number of seconds: ${value}`,
    );
  }
  return seconds;
}

function readUrl(readSetting: ReadSetting, name: string): URL {
  const value = readRequired(readSetting, name);
  try {
    return new URL(value);
  } catch {
    throw new HubConfigError(`${name} is not a URL: ${value}`);
  }
}

function readOrigin(readSetting: ReadSetting, name: string): URL {
  const url = readUrl(readSetting, name);
  if (url.protocol !== 'https:' && !isOnThisMachine(url)) {
    throw new HubConfigError(`${name} must be https outside this machine`);
  }
  return new URL(url.origin);
}

function readSessionKey(readSetting: ReadSetting): Buffer {
  const sessionKey = Buffer.from(readRequired(readSetting, 'HUB_SESSION_KEY'));
  if (sessionKey.length < MINIMUM_SESSION_KEY_BYTES) {
    throw new HubConfigError(
      `HUB_SESSION_KEY must be at least ${MINIMUM_SESSION_KEY_BYTES} bytes`,
    );
  }
  return sessionKey;
}

function isOnThisMachine(url: URL): boolean {
  return LOOPBACK_HOSTS.has(url.hostname);
}

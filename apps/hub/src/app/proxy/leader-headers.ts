import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';

// Hop-by-hop headers belong to one connection and are never passed on (RFC 9110, section 7.6.1).
const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

// The hub's own cookie stays with the hub, and nothing may ask the leader to treat a GET as another method.
const WITHHELD_FROM_LEADER = [
  'cookie',
  'authorization',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'x-http-method',
  'x-http-method-override',
  'x-method-override',
];

// Only the hub sets cookies on a site's subdomain.
const WITHHELD_FROM_VIEWER = ['set-cookie'];

const CHUNKED_FRAMING = { 'transfer-encoding': 'chunked' };

const WEBSOCKET_UPGRADE_HEADERS = {
  connection: 'Upgrade',
  upgrade: 'websocket',
};

export function buildLeaderHeaders(
  viewerHeaders: IncomingHttpHeaders,
  leaderHost: string,
): OutgoingHttpHeaders {
  return {
    ...withoutHeaders(viewerHeaders, [
      ...HOP_BY_HOP_HEADERS,
      ...namedInConnection(viewerHeaders),
      ...WITHHELD_FROM_LEADER,
      'host',
    ]),
    ...chunkedFramingFor(viewerHeaders),
    host: leaderHost,
  };
}

export function buildLeaderUpgradeHeaders(
  viewerHeaders: IncomingHttpHeaders,
  leaderHost: string,
): OutgoingHttpHeaders {
  return {
    ...buildLeaderHeaders(viewerHeaders, leaderHost),
    ...WEBSOCKET_UPGRADE_HEADERS,
  };
}

export function buildViewerHeaders(
  leaderHeaders: IncomingHttpHeaders,
): OutgoingHttpHeaders {
  return withoutHeaders(leaderHeaders, [
    ...HOP_BY_HOP_HEADERS,
    ...namedInConnection(leaderHeaders),
    ...WITHHELD_FROM_VIEWER,
  ]);
}

/** The head of a 101 answer, written straight to the viewer's socket once the leader has switched protocols. */
export function formatSwitchingProtocols(
  leaderHeaders: IncomingHttpHeaders,
): string {
  const kept = withoutHeaders(leaderHeaders, [
    ...HOP_BY_HOP_HEADERS,
    ...WITHHELD_FROM_VIEWER,
  ]);
  const lines = Object.entries({ ...kept, ...WEBSOCKET_UPGRADE_HEADERS }).map(
    ([name, value]) => `${name}: ${String(value)}`,
  );
  return ['HTTP/1.1 101 Switching Protocols', ...lines, '', ''].join('\r\n');
}

// A polling POST of unknown length is sent on chunked, said outright rather than left to Node's default for POST.
function chunkedFramingFor(
  viewerHeaders: IncomingHttpHeaders,
): OutgoingHttpHeaders {
  const isChunkedWithoutLength =
    viewerHeaders['transfer-encoding'] !== undefined &&
    viewerHeaders['content-length'] === undefined;
  return isChunkedWithoutLength ? CHUNKED_FRAMING : {};
}

function namedInConnection(headers: IncomingHttpHeaders): string[] {
  const connection = headers.connection ?? '';
  return connection
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '');
}

function withoutHeaders(
  headers: IncomingHttpHeaders,
  names: string[],
): OutgoingHttpHeaders {
  const withheld = new Set(names);
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => !withheld.has(name) && value !== undefined,
    ),
  );
}

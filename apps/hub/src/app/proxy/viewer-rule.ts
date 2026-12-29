import type { IncomingHttpHeaders } from 'node:http';

/** The parts of a request the viewer rule reads: its method, its request target, its Upgrade header if any, and whether it carries a body. */
export interface ViewerRequest {
  method: string | undefined;
  target: string | undefined;
  upgrade: string | undefined;
  hasBody: boolean;
}

/** Where the dashboard's socket lives; the leader's gateway handles no incoming messages. */
export const SOCKET_PATH = '/socket.io/';

const LOOKING_METHODS = new Set(['GET', 'HEAD']);
const SOCKET_POLLING_METHOD = 'POST';
const SOCKET_UPGRADE_METHOD = 'GET';
const WEBSOCKET_PROTOCOL = 'websocket';
const QUERY_OR_FRAGMENT = /[?#]/;
const EMPTY_LENGTH = '0';

/**
 * A viewer may look at anything and hold the dashboard's socket open, and nothing else:
 * GET and HEAD anywhere with no body, plus a WebSocket upgrade with no body or a polling POST at
 * exactly /socket.io/. Everything else is refused before the leader is ever asked.
 */
export function isAllowedForViewer(request: ViewerRequest): boolean {
  const path = readPath(request.target);
  if (path === null) {
    return false;
  }
  if (isSocketPoll(request, path)) {
    return true;
  }
  if (request.hasBody) {
    return false;
  }
  if (request.upgrade !== undefined) {
    return isSocketUpgrade(request, path);
  }
  return LOOKING_METHODS.has(request.method ?? '');
}

/** A body is announced by Transfer-Encoding or by a Content-Length other than 0, never by anything else (RFC 9112, section 6.3). */
export function hasRequestBody(headers: IncomingHttpHeaders): boolean {
  const contentLength = headers['content-length'];
  return (
    headers['transfer-encoding'] !== undefined ||
    (contentLength !== undefined && contentLength.trim() !== EMPTY_LENGTH)
  );
}

function isSocketPoll(request: ViewerRequest, path: string): boolean {
  return (
    request.method === SOCKET_POLLING_METHOD &&
    request.upgrade === undefined &&
    path === SOCKET_PATH
  );
}

function isSocketUpgrade(request: ViewerRequest, path: string): boolean {
  return (
    request.method === SOCKET_UPGRADE_METHOD &&
    request.upgrade?.trim().toLowerCase() === WEBSOCKET_PROTOCOL &&
    path === SOCKET_PATH
  );
}

// Only an origin-form target, which is all the hub ever forwards, so a path cannot hide in an absolute URL.
function readPath(target: string | undefined): string | null {
  if (!target?.startsWith('/')) {
    return null;
  }
  return target.split(QUERY_OR_FRAGMENT, 1)[0];
}

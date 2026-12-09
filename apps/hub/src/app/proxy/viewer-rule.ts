/** The parts of a request the viewer rule reads: its method, its request target, and its Upgrade header if any. */
export interface ViewerRequest {
  method: string | undefined;
  target: string | undefined;
  upgrade: string | undefined;
}

/** Where the dashboard's socket lives; the leader's gateway handles no incoming messages. */
export const SOCKET_PATH = '/socket.io/';

const LOOKING_METHODS = new Set(['GET', 'HEAD']);
const SOCKET_POLLING_METHOD = 'POST';
const SOCKET_UPGRADE_METHOD = 'GET';
const WEBSOCKET_PROTOCOL = 'websocket';
const QUERY_OR_FRAGMENT = /[?#]/;

/**
 * A viewer may look at anything and hold the dashboard's socket open, and nothing else:
 * GET and HEAD anywhere, plus a WebSocket upgrade or a polling POST at exactly /socket.io/.
 * Everything else is refused before the leader is ever asked.
 */
export function isAllowedForViewer(request: ViewerRequest): boolean {
  const path = readPath(request.target);
  if (path === null) {
    return false;
  }
  if (request.upgrade !== undefined) {
    return isSocketUpgrade(request, path);
  }
  const method = request.method ?? '';
  return (
    LOOKING_METHODS.has(method) ||
    (method === SOCKET_POLLING_METHOD && path === SOCKET_PATH)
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

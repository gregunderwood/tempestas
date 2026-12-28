import type { Page, WebSocketRoute } from '@playwright/test';
import type { RealtimeEvent, RealtimePayloads } from '@tempestas/domain';

export interface PushedEvent {
  event: RealtimeEvent;
  payload: RealtimePayloads[RealtimeEvent];
}

/** An event of any socket, as the hub's own live feed carries. */
export interface PushedMessage {
  event: string;
  payload: unknown;
}

const SOCKET_IO_URLS = /\/socket\.io\//;
const SOCKET_SESSION_ID = 'smoke-test';
const HEARTBEAT_NEVER_DUE_MILLISECONDS = 3_600_000;

// Engine.IO v4 packet types, then Socket.IO v5 packet types inside its message packet.
const ENGINE_OPEN = '0';
const ENGINE_MESSAGE = '4';
const SOCKET_CONNECT = '0';
const SOCKET_EVENT = '2';
const NAMESPACE_CONNECT_REQUEST = ENGINE_MESSAGE + SOCKET_CONNECT;

// Answers the app's Socket.IO websocket itself, so no server or proxy is asked.
export function installFakeRealtimeServer(
  page: Page,
  eventsOnConnect: readonly PushedEvent[],
): Promise<void> {
  return installFakeSocket(page, SOCKET_IO_URLS, eventsOnConnect);
}

export async function installFakeSocket(
  page: Page,
  socketUrls: RegExp,
  eventsOnConnect: readonly PushedMessage[],
): Promise<void> {
  await page.routeWebSocket(socketUrls, (socket) => {
    socket.onMessage((frame) => {
      if (frame === NAMESPACE_CONNECT_REQUEST) {
        acceptNamespace(socket, eventsOnConnect);
      }
    });
    openEngineSession(socket);
  });
}

function openEngineSession(socket: WebSocketRoute): void {
  socket.send(
    ENGINE_OPEN +
      JSON.stringify({
        sid: SOCKET_SESSION_ID,
        upgrades: [],
        pingInterval: HEARTBEAT_NEVER_DUE_MILLISECONDS,
        pingTimeout: HEARTBEAT_NEVER_DUE_MILLISECONDS,
        maxPayload: Number.MAX_SAFE_INTEGER,
      }),
  );
}

function acceptNamespace(
  socket: WebSocketRoute,
  eventsOnConnect: readonly PushedMessage[],
): void {
  socket.send(
    NAMESPACE_CONNECT_REQUEST + JSON.stringify({ sid: SOCKET_SESSION_ID }),
  );
  for (const { event, payload } of eventsOnConnect) {
    socket.send(
      ENGINE_MESSAGE + SOCKET_EVENT + JSON.stringify([event, payload]),
    );
  }
}

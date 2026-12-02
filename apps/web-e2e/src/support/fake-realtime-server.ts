import type { Page, WebSocketRoute } from '@playwright/test';
import type { RealtimeEvent, RealtimePayloads } from '@tempestas/domain';

export interface PushedEvent {
  event: RealtimeEvent;
  payload: RealtimePayloads[RealtimeEvent];
}

const SOCKET_IO_URLS = /\/socket\.io\//;
const SOCKET_SESSION_ID = 'smoke-test';
const HEARTBEAT_NEVER_DUE_MILLISECONDS = 3_600_000;

// Engine.IO v4 packet types, then Socket.IO v5 packet types inside its message packet.
const ENGINE_OPEN = '0';
const ENGINE_PING = '2';
const ENGINE_PONG = '3';
const ENGINE_MESSAGE = '4';
const SOCKET_CONNECT = '0';
const SOCKET_EVENT = '2';
const NAMESPACE_CONNECT_REQUEST = ENGINE_MESSAGE + SOCKET_CONNECT;

// Answers the app's Socket.IO websocket itself, so no server or proxy is asked.
export async function installFakeRealtimeServer(
  page: Page,
  eventsOnConnect: readonly PushedEvent[],
): Promise<void> {
  await page.routeWebSocket(SOCKET_IO_URLS, (socket) => {
    socket.onMessage((frame) => {
      if (frame === ENGINE_PING) socket.send(ENGINE_PONG);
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
  eventsOnConnect: readonly PushedEvent[],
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

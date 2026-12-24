import {
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  request as sendRequest,
} from 'node:http';
import { connect as connectRaw } from 'node:net';
import { io, type Socket } from 'socket.io-client';

const HUB_ADDRESS = '127.0.0.1';
const ENGINE_OPEN = '0';
const NAMESPACE_CONNECT = '40';
const POLLING_PATH = '/socket.io/?EIO=4&transport=polling';
const LINE_END = '\r\n';
const STATUS_LINE = /^HTTP\/1\.1 (\d{3})/;

export interface SiteAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface SiteRequest {
  method?: string;
  path: string;
  headers?: OutgoingHttpHeaders;
  body?: string;
}

/** A request to the hub on this machine as if to a site's subdomain, by its Host header, since no DNS names the site here. */
export function requestSite(
  hubPort: number,
  siteHost: string,
  siteRequest: SiteRequest,
): Promise<SiteAnswer> {
  return new Promise((resolve, reject) => {
    const outgoing = sendRequest(
      {
        host: HUB_ADDRESS,
        port: hubPort,
        method: siteRequest.method ?? 'GET',
        path: siteRequest.path,
        headers: { ...siteRequest.headers, host: `${siteHost}:${hubPort}` },
      },
      (incoming) => {
        let body = '';
        incoming.setEncoding('utf8');
        incoming.on('data', (chunk: string) => (body += chunk));
        incoming.on('end', () =>
          resolve({
            status: incoming.statusCode ?? 0,
            headers: incoming.headers,
            body,
          }),
        );
        incoming.on('error', reject);
      },
    );
    outgoing.on('error', reject);
    outgoing.end(siteRequest.body);
  });
}

/**
 * Writes a request byte for byte, framing and all, as no HTTP client will, and reads back the status
 * the hub answers with. The request asks the hub to close the connection after answering.
 */
export function sendRawToSite(
  hubPort: number,
  siteHost: string,
  head: string[],
  body: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connectRaw(hubPort, HUB_ADDRESS);
    let answer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (answer += chunk));
    socket.on('error', reject);
    socket.on('end', () => resolve(Number(STATUS_LINE.exec(answer)?.[1] ?? 0)));
    socket.write(
      [
        ...head,
        `Host: ${siteHost}:${hubPort}`,
        'Connection: close',
        '',
        body,
      ].join(LINE_END),
    );
  });
}

export interface PollingSession {
  sessionId: string;
  /** One long-poll GET, as the dashboard sends when the WebSocket upgrade is blocked. */
  poll(): Promise<SiteAnswer>;
  send(packet: string): Promise<SiteAnswer>;
}

/** Opens an Engine.IO polling session by hand, since the Node client cannot send a cookie with polling. */
export async function openPollingSession(
  hubPort: number,
  siteHost: string,
  cookie: string,
): Promise<PollingSession> {
  const headers = { cookie };
  const handshake = await requestSite(hubPort, siteHost, {
    path: POLLING_PATH,
    headers,
  });
  if (!handshake.body.startsWith(ENGINE_OPEN)) {
    throw new Error(
      `No polling session: ${handshake.status} ${handshake.body}`,
    );
  }
  const { sid } = JSON.parse(handshake.body.slice(ENGINE_OPEN.length)) as {
    sid: string;
  };
  const sessionPath = `${POLLING_PATH}&sid=${sid}`;
  const session: PollingSession = {
    sessionId: sid,
    poll: () => requestSite(hubPort, siteHost, { path: sessionPath, headers }),
    send: (packet) =>
      requestSite(hubPort, siteHost, {
        method: 'POST',
        path: sessionPath,
        headers: { ...headers, 'content-type': 'text/plain;charset=UTF-8' },
        body: packet,
      }),
  };
  await session.send(NAMESPACE_CONNECT);
  return session;
}

/** The dashboard's own client, held to the WebSocket transport and never reconnecting by itself. */
export function connectSiteWebSocket(
  hubPort: number,
  siteHost: string,
  cookie: string,
  socketPath?: string,
): Socket {
  return io(`http://${HUB_ADDRESS}:${hubPort}`, {
    path: socketPath,
    transports: ['websocket'],
    extraHeaders: { host: `${siteHost}:${hubPort}`, cookie },
    reconnection: false,
    forceNew: true,
  });
}

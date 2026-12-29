import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { REALTIME_EVENTS } from '@tempestas/domain';
import { Server as SocketServer } from 'socket.io';
import {
  buildFakeHealthReport,
  buildFakeLeaderAnswers,
  buildFakeReading,
  DEFAULT_FAKE_LEADER_HEALTH,
  type FakeLeaderHealth,
} from './fake-leader-answers';
import { LEADER_HEALTH_PATH } from '../app/sites/leader-health-request';

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const API_PREFIX = '/api/';
const SOCKET_PATH = '/socket.io/';
const INDEX_FILE = 'index.html';
const DEFAULT_READING_INTERVAL_MS = 3_000;
const LOOKING_METHODS = new Set(['GET', 'HEAD']);
const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.svg', 'image/svg+xml'],
  ['.woff2', 'font/woff2'],
  ['.json', 'application/json'],
]);
const PLACEHOLDER_PAGE =
  '<!doctype html><html><head><title>Fake leader</title></head><body>The fake leader has no dashboard built.</body></html>';

export interface RecordedLeaderRequest {
  method: string;
  path: string;
  isUpgrade: boolean;
  headers: IncomingHttpHeaders;
}

export interface FakeLeaderOptions {
  port?: number;
  host?: string;
  /** The built dashboard, such as dist/apps/web/browser; a placeholder page is served without one. */
  dashboardDirectory?: string;
  readingIntervalMs?: number;
  health?: FakeLeaderHealth;
  onRequest?: (request: RecordedLeaderRequest) => void;
}

export interface RunningFakeLeader {
  port: number;
  /** Every request that reached the leader, socket requests included, in order. */
  requests: RecordedLeaderRequest[];
  health(): FakeLeaderHealth;
  changeHealth(changes: Partial<FakeLeaderHealth>): void;
  /** Hangs up on the next health read, as a network that loses it does; the one after is answered. */
  dropNextHealthRead(): void;
  countConnectedSockets(): number;
  stop(): Promise<void>;
}

/** A stand-in for a site's leader: the dashboard, stubbed answers, a reading pushed every few seconds, and a log of all it was asked. */
export async function startFakeLeader(
  options: FakeLeaderOptions = {},
): Promise<RunningFakeLeader> {
  const requests: RecordedLeaderRequest[] = [];
  const answers = buildFakeLeaderAnswers();
  let health = options.health ?? DEFAULT_FAKE_LEADER_HEALTH;
  const answerHealth = (): void => {
    answers.set(LEADER_HEALTH_PATH, buildFakeHealthReport(health, new Date()));
  };
  answerHealth();
  let isNextHealthReadDropped = false;
  const server = createServer((request, response) => {
    if (isNextHealthReadDropped && request.url === LEADER_HEALTH_PATH) {
      isNextHealthReadDropped = false;
      request.socket.destroy();
      return;
    }
    answer(request, response, answers, options.dashboardDirectory);
  });
  const sockets = new SocketServer(server, {
    path: SOCKET_PATH,
    serveClient: false,
  });
  const record = (request: IncomingMessage): void => {
    const recorded = recordOf(request);
    requests.push(recorded);
    options.onRequest?.(recorded);
  };
  server.prependListener('request', record);
  server.prependListener('upgrade', record);
  const pushReadings = startPushingReadings(
    sockets,
    options.readingIntervalMs ?? DEFAULT_READING_INTERVAL_MS,
  );
  await listen(server, options);
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    health: () => health,
    changeHealth: (changes) => {
      health = { ...health, ...changes };
      answerHealth();
    },
    dropNextHealthRead: () => {
      isNextHealthReadDropped = true;
    },
    countConnectedSockets: () => sockets.of('/').sockets.size,
    stop: async () => {
      clearInterval(pushReadings);
      await sockets.close();
    },
  };
}

function startPushingReadings(
  sockets: SocketServer,
  intervalMs: number,
): NodeJS.Timeout {
  let step = 0;
  sockets.on('connection', (socket) => {
    socket.emit(REALTIME_EVENTS.environment, {
      environment: 'production',
      isReplay: false,
    });
    socket.emit(
      REALTIME_EVENTS.readingLatest,
      buildFakeReading(step, new Date()),
    );
  });
  return setInterval(() => {
    step += 1;
    sockets.emit(
      REALTIME_EVENTS.readingLatest,
      buildFakeReading(step, new Date()),
    );
  }, intervalMs);
}

function recordOf(request: IncomingMessage): RecordedLeaderRequest {
  return {
    method: request.method ?? '',
    path: request.url ?? '',
    isUpgrade: request.headers.upgrade !== undefined,
    headers: request.headers,
  };
}

function answer(
  request: IncomingMessage,
  response: ServerResponse,
  answers: ReadonlyMap<string, unknown>,
  dashboardDirectory: string | undefined,
): void {
  const path = new URL(request.url ?? '/', 'http://leader').pathname;
  if (!LOOKING_METHODS.has(request.method ?? '')) {
    // A real leader would act on it; answering as one makes a leak plain in the log rather than an error.
    sendJson(response, HTTP_OK, { changed: true });
    return;
  }
  if (path.startsWith(API_PREFIX)) {
    const stubbed = answers.get(path);
    sendJson(
      response,
      stubbed === undefined ? HTTP_NOT_FOUND : HTTP_OK,
      stubbed ?? { message: 'Not stubbed by the fake leader' },
    );
    return;
  }
  serveDashboard(response, path, dashboardDirectory);
}

function serveDashboard(
  response: ServerResponse,
  path: string,
  dashboardDirectory: string | undefined,
): void {
  if (!dashboardDirectory) {
    response.writeHead(HTTP_OK, { 'content-type': CONTENT_TYPES.get('.html') });
    response.end(PLACEHOLDER_PAGE);
    return;
  }
  const file = findDashboardFile(dashboardDirectory, path);
  response.writeHead(HTTP_OK, {
    'content-type':
      CONTENT_TYPES.get(extname(file)) ?? 'application/octet-stream',
  });
  response.end(readFileSync(file));
}

// An unknown path is one of the dashboard's own routes, so it gets index.html, as the leader's static server does.
function findDashboardFile(dashboardDirectory: string, path: string): string {
  const candidate = normalize(join(dashboardDirectory, path));
  const isInside = candidate.startsWith(normalize(dashboardDirectory));
  const isFile =
    isInside && existsSync(candidate) && statSync(candidate).isFile();
  return isFile ? candidate : join(dashboardDirectory, INDEX_FILE);
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function listen(server: Server, options: FakeLeaderOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () =>
      resolve(),
    );
  });
}

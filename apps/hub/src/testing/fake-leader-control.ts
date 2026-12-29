import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_FAKE_LEADER_HEALTH,
  type FakeLeaderHealth,
} from './fake-leader-answers';
import {
  type FakeLeaderOptions,
  type RunningFakeLeader,
  startFakeLeader,
} from './fake-leader';

const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const CONTROL_HOST = '127.0.0.1';
const CONTROL_PATH = /^\/leaders\/([a-z0-9-]+)\/(health|stop|start)$/;

type ControlAction = 'health' | 'stop' | 'start';

export interface ControlledLeader {
  options: FakeLeaderOptions;
  running: RunningFakeLeader | null;
}

export interface RunningLeaderControl {
  port: number;
  stop(): Promise<void>;
}

/**
 * Lets a walkthrough change what a fake leader reports, or stop and start it, while the hub watches:
 * PUT /leaders/<slug>/health with the changes, POST /leaders/<slug>/stop or /start. A port of its
 * own, so nothing it is asked shows in a leader's request log.
 */
export async function startLeaderControl(
  leaders: Map<string, ControlledLeader>,
  port: number,
): Promise<RunningLeaderControl> {
  const server = createServer((request, response) => {
    void answerControl(leaders, request, response);
  });
  await listen(server, port);
  return {
    port: (server.address() as AddressInfo).port,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export async function startControlledLeader(
  options: FakeLeaderOptions,
): Promise<ControlledLeader> {
  return { options, running: await startFakeLeader(options) };
}

async function answerControl(
  leaders: Map<string, ControlledLeader>,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const [, slug, action] = CONTROL_PATH.exec(request.url ?? '') ?? [];
  const leader = slug ? leaders.get(slug) : undefined;
  if (!leader) {
    answer(response, HTTP_NOT_FOUND);
    return;
  }
  try {
    await act(leader, action as ControlAction, await readJson(request));
    answer(response, HTTP_NO_CONTENT);
  } catch (error) {
    answer(response, HTTP_BAD_REQUEST, String(error));
  }
}

async function act(
  leader: ControlledLeader,
  action: ControlAction,
  body: unknown,
): Promise<void> {
  if (action === 'health') {
    const changes = body as Partial<FakeLeaderHealth>;
    const current =
      leader.running?.health() ??
      leader.options.health ??
      DEFAULT_FAKE_LEADER_HEALTH;
    leader.options = { ...leader.options, health: { ...current, ...changes } };
    leader.running?.changeHealth(changes);
    return;
  }
  if (action === 'stop') {
    await leader.running?.stop();
    leader.running = null;
    return;
  }
  leader.running ??= await startFakeLeader(leader.options);
}

function readJson(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      try {
        resolve(body === '' ? {} : JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function answer(response: ServerResponse, status: number, text = ''): void {
  response.writeHead(status, { 'content-type': 'text/plain' });
  response.end(text);
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, CONTROL_HOST, () => resolve());
  });
}

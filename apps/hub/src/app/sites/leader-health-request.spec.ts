import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type LeaderHealthResult,
  requestLeaderHealth,
} from './leader-health-request';

const LEADER_ADDRESS = '127.0.0.1';
const TIMEOUT_MS = 500;
const OVERSIZED_BYTES = 70 * 1024;

function unread(failure: string): LeaderHealthResult {
  return { isRead: false, failure };
}

describe('requestLeaderHealth', () => {
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) =>
      server ? server.close(() => resolve()) : resolve(),
    );
    server = undefined;
  });

  async function leaderAnswering(
    answer: (response: ServerResponse) => void,
  ): Promise<number> {
    server = createServer((_request, response) => answer(response));
    await new Promise<void>((resolve) =>
      server?.listen(0, LEADER_ADDRESS, () => resolve()),
    );
    return (server.address() as AddressInfo).port;
  }

  function askLeaderAt(port: number): Promise<LeaderHealthResult> {
    return requestLeaderHealth({
      leaderAddress: LEADER_ADDRESS,
      leaderPort: port,
      timeoutMs: TIMEOUT_MS,
    });
  }

  it('gives back the report a leader answers with', async () => {
    const port = await leaderAnswering((response) =>
      response.end(JSON.stringify({ status: 'ok' })),
    );
    expect(await askLeaderAt(port)).toEqual({
      isRead: true,
      reading: {
        productVersion: null,
        hubContract: '1.0',
        availableRelease: null,
        reportsRelease: false,
      },
    });
  });

  it('names the status of an answer other than 200', async () => {
    const port = await leaderAnswering((response) => {
      response.statusCode = 503;
      response.end(JSON.stringify({ status: 'ok' }));
    });
    expect(await askLeaderAt(port)).toEqual(unread('answered with status 503'));
  });

  it('says an answer that is not JSON is no health report', async () => {
    const port = await leaderAnswering((response) =>
      response.end('<html>a captive portal</html>'),
    );
    expect(await askLeaderAt(port)).toEqual(
      unread('the answer is not a health report'),
    );
  });

  it('says a report whose contract it cannot read is no health report', async () => {
    const port = await leaderAnswering((response) =>
      response.end(JSON.stringify({ status: 'ok', hubContract: 'newest' })),
    );
    expect(await askLeaderAt(port)).toEqual(
      unread('the answer is not a health report'),
    );
  });

  it('names a refused connection, and not the address that refused it', async () => {
    const port = await leaderAnswering((response) => response.end());
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    expect(await askLeaderAt(port)).toEqual(unread('refused the connection'));
  });

  it('names a connection the leader drops without answering by its code alone', async () => {
    const port = await leaderAnswering((response) =>
      response.socket?.destroy(),
    );
    expect(await askLeaderAt(port)).toEqual(
      unread('the connection failed (ECONNRESET)'),
    );
  });

  it('says a leader that never answers timed out', async () => {
    const port = await leaderAnswering(() => undefined);
    expect(await askLeaderAt(port)).toEqual(unread('timed out'));
  });

  it('stops reading an answer far larger than any health report', async () => {
    const port = await leaderAnswering((response) =>
      response.end(`"${'x'.repeat(OVERSIZED_BYTES)}"`),
    );
    expect(await askLeaderAt(port)).toEqual(
      unread('the answer is too large for a health report'),
    );
  });

  it('gives up on an answer that starts but never finishes', async () => {
    const port = await leaderAnswering((response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"status":');
    });
    expect(await askLeaderAt(port)).toEqual(unread('timed out'));
  });
});

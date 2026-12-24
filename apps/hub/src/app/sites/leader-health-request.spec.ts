import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requestLeaderHealth } from './leader-health-request';

const LEADER_ADDRESS = '127.0.0.1';
const TIMEOUT_MS = 500;
const OVERSIZED_BYTES = 70 * 1024;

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

  function askLeaderAt(port: number): Promise<unknown> {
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
    expect(await askLeaderAt(port)).toEqual({ status: 'ok' });
  });

  it('gives back nothing for an answer other than 200', async () => {
    const port = await leaderAnswering((response) => {
      response.statusCode = 503;
      response.end(JSON.stringify({ status: 'ok' }));
    });
    expect(await askLeaderAt(port)).toBeNull();
  });

  it('gives back nothing for an answer that is not JSON', async () => {
    const port = await leaderAnswering((response) =>
      response.end('<html>a captive portal</html>'),
    );
    expect(await askLeaderAt(port)).toBeNull();
  });

  it('stops reading an answer far larger than any health report', async () => {
    const port = await leaderAnswering((response) =>
      response.end(`"${'x'.repeat(OVERSIZED_BYTES)}"`),
    );
    expect(await askLeaderAt(port)).toBeNull();
  });

  it('gives up on an answer that starts but never finishes', async () => {
    const port = await leaderAnswering((response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"status":');
    });
    expect(await askLeaderAt(port)).toBeNull();
  });
});

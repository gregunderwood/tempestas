import { request as requestFromLeader } from 'node:http';
import { type LeaderHealthReading, readLeaderHealth } from './leader-health';
import { formatLeaderHost } from './site-address';

/** The one request the hub makes of a leader on its own account. */
export const LEADER_HEALTH_PATH = '/api/health';

const HTTP_OK = 200;
// A health report is a few hundred bytes; anything far larger is not one.
const MAXIMUM_REPORT_BYTES = 64 * 1024;
const CONNECTION_REFUSED = 'ECONNREFUSED';
const NOT_A_HEALTH_REPORT = 'the answer is not a health report';

/** What a leader's health report said, or why there is none to read, in words that name no address and quote no answer. */
export type LeaderHealthResult =
  | { isRead: true; reading: LeaderHealthReading }
  | { isRead: false; failure: string };

export interface LeaderHealthTarget {
  leaderAddress: string;
  leaderPort: number;
  timeoutMs: number;
}

/**
 * GET /api/health with only Host and Accept, never a person's cookie or a hub header, so the
 * leader learns nothing but that the hub looked.
 */
export function requestLeaderHealth(
  target: LeaderHealthTarget,
): Promise<LeaderHealthResult> {
  return new Promise((resolve) => {
    const timeout = AbortSignal.timeout(target.timeoutMs);
    const fail = (failure: string): void => resolve({ isRead: false, failure });
    const failToConnect = (error: NodeJS.ErrnoException): void =>
      fail(timeout.aborted ? 'timed out' : describeConnectionError(error));
    const leaderRequest = requestFromLeader({
      host: target.leaderAddress,
      port: target.leaderPort,
      method: 'GET',
      path: LEADER_HEALTH_PATH,
      headers: {
        host: formatLeaderHost(target.leaderAddress, target.leaderPort),
        accept: 'application/json',
      },
      agent: false,
      signal: timeout,
    });
    leaderRequest.on('error', failToConnect);
    leaderRequest.on('response', (response) => {
      response.on('error', failToConnect);
      if (response.statusCode !== HTTP_OK) {
        response.resume();
        fail(`answered with status ${response.statusCode}`);
        return;
      }
      const chunks: Buffer[] = [];
      let receivedBytes = 0;
      response.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > MAXIMUM_REPORT_BYTES) {
          fail('the answer is too large for a health report');
          leaderRequest.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve(readReport(Buffer.concat(chunks))));
    });
    leaderRequest.end();
  });
}

// The code alone: Node's message carries the leader's address.
function describeConnectionError({ code }: NodeJS.ErrnoException): string {
  return code === CONNECTION_REFUSED
    ? 'refused the connection'
    : `the connection failed (${code ?? 'no reason given'})`;
}

function readReport(body: Buffer): LeaderHealthResult {
  const reading = readLeaderHealth(parseJson(body));
  return reading
    ? { isRead: true, reading }
    : { isRead: false, failure: NOT_A_HEALTH_REPORT };
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
}

import { request as requestFromLeader } from 'node:http';
import { formatLeaderHost } from './site-address';

/** The one request the hub makes of a leader on its own account. */
export const LEADER_HEALTH_PATH = '/api/health';

const HTTP_OK = 200;
// A health report is a few hundred bytes; anything far larger is not one.
const MAXIMUM_REPORT_BYTES = 64 * 1024;

export interface LeaderHealthTarget {
  leaderAddress: string;
  leaderPort: number;
  timeoutMs: number;
}

/**
 * GET /api/health with only Host and Accept, never a person's cookie or a hub header, so the
 * leader learns nothing but that the hub looked. Null when the leader did not answer it in time.
 */
export function requestLeaderHealth(
  target: LeaderHealthTarget,
): Promise<unknown> {
  return new Promise((resolve) => {
    const answerNothing = (): void => resolve(null);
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
      signal: AbortSignal.timeout(target.timeoutMs),
    });
    leaderRequest.on('error', answerNothing);
    leaderRequest.on('response', (response) => {
      response.on('error', answerNothing);
      if (response.statusCode !== HTTP_OK) {
        response.resume();
        answerNothing();
        return;
      }
      const chunks: Buffer[] = [];
      let receivedBytes = 0;
      response.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > MAXIMUM_REPORT_BYTES) {
          leaderRequest.destroy();
          answerNothing();
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve(parseJson(Buffer.concat(chunks))));
    });
    leaderRequest.end();
  });
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
}

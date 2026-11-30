import { connect, type IClientOptions, type MqttClient } from 'mqtt';
import {
  SiteEnvironment,
  TWIN_BROKER_MARKER_SCHEMA,
  TWIN_BROKER_MARKER_TOPIC,
} from '@tempestas/domain';
import { describeError } from '../common/describe-error';
import { parseJson } from './mqtt-codec';
import { rejectAfter } from './reject-after';

/** Long enough for a retained message to follow its SUBACK, short enough that a refusal is prompt. */
export const TWIN_BROKER_CHECK_TIMEOUT_MS = 5_000;
const SUBSCRIBE_FAILURE_QOS = 128;
const CHECK_SUBSCRIBE_OPTIONS = { qos: 1 } as const;

export class TwinBrokerRefusedError extends Error {}

export interface TwinBrokerCredentials {
  clientId: string;
  username?: string;
  password?: string;
}

export type TwinBrokerCheck = (
  url: string,
  credentials: TwinBrokerCredentials,
) => Promise<void>;

export type MarkerVerdict =
  { isTwinBroker: true } | { isTwinBroker: false; reason: string };

export function judgeTwinBrokerMarker(payload: Buffer): MarkerVerdict {
  const json = parseJson(payload);
  if (json.ok === false) {
    return { isTwinBroker: false, reason: `its marker is ${json.reason}` };
  }
  const { schema, environment } = json.value;
  if (schema !== TWIN_BROKER_MARKER_SCHEMA) {
    return {
      isTwinBroker: false,
      reason: `its marker has schema ${String(schema)}, not ${TWIN_BROKER_MARKER_SCHEMA}`,
    };
  }
  if (environment !== SiteEnvironment.Twin) {
    return {
      isTwinBroker: false,
      reason: `its marker names environment ${String(environment)}, not ${SiteEnvironment.Twin}`,
    };
  }
  return { isTwinBroker: true };
}

// A probe of its own, with no will and no publish: a twin's will on a real broker would fail every real node safe.
export async function confirmTwinBroker(
  url: string,
  credentials: TwinBrokerCredentials,
  timeoutMs = TWIN_BROKER_CHECK_TIMEOUT_MS,
): Promise<void> {
  const client = connect(url, buildProbeOptions(credentials, timeoutMs));
  try {
    const verdict = await rejectAfter(
      readMarker(client),
      timeoutMs,
      `no retained ${TWIN_BROKER_MARKER_TOPIC} arrived within ${timeoutMs}ms`,
    );
    if (verdict.isTwinBroker === false) {
      throw new TwinBrokerRefusedError(verdict.reason);
    }
  } catch (error: unknown) {
    throw toRefusal(error);
  } finally {
    client.end(true);
  }
}

function buildProbeOptions(
  credentials: TwinBrokerCredentials,
  timeoutMs: number,
): IClientOptions {
  return {
    clientId: `${credentials.clientId}-twin-check`,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: timeoutMs,
    ...(credentials.username ? { username: credentials.username } : {}),
    ...(credentials.password ? { password: credentials.password } : {}),
  };
}

function readMarker(client: MqttClient): Promise<MarkerVerdict> {
  return new Promise<MarkerVerdict>((resolve, reject) => {
    client.on('message', (topic, payload) => {
      if (topic === TWIN_BROKER_MARKER_TOPIC) {
        resolve(judgeTwinBrokerMarker(payload));
      }
    });
    client.on('error', (error) =>
      reject(new Error(`the broker refused the connection: ${error.message}`)),
    );
    client.on('connect', () => {
      subscribeToMarker(client).catch(reject);
    });
  });
}

// A real broker may refuse this subscribe; where it grants it, no marker arrives because no real identity may write one.
async function subscribeToMarker(client: MqttClient): Promise<void> {
  const grants = await client.subscribeAsync(
    TWIN_BROKER_MARKER_TOPIC,
    CHECK_SUBSCRIBE_OPTIONS,
  );
  if (grants.some((grant) => grant.qos === SUBSCRIBE_FAILURE_QOS)) {
    throw new Error(
      `the broker refused a subscription to ${TWIN_BROKER_MARKER_TOPIC}, so it is not a twin's broker`,
    );
  }
}

function toRefusal(error: unknown): TwinBrokerRefusedError {
  if (error instanceof TwinBrokerRefusedError) return error;
  return new TwinBrokerRefusedError(describeError(error));
}

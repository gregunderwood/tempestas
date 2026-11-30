import { connect, type IClientOptions, type MqttClient } from 'mqtt';
import {
  BROKER_ENVIRONMENT_MARKER_SCHEMA,
  BROKER_ENVIRONMENT_MARKER_TOPIC,
  type EnvironmentName,
} from '@tempestas/domain';
import { describeError } from '../common/describe-error';
import { parseJson } from './mqtt-codec';
import { rejectAfter } from './reject-after';

/** Long enough for a retained message to follow its SUBACK, short enough that a refusal is prompt. */
export const BROKER_ENVIRONMENT_CHECK_TIMEOUT_MS = 5_000;
const SUBSCRIBE_FAILURE_QOS = 128;
const CHECK_SUBSCRIBE_OPTIONS = { qos: 1 } as const;

export class BrokerEnvironmentRefusedError extends Error {}

export interface BrokerCredentials {
  clientId: string;
  username?: string;
  password?: string;
}

export type BrokerEnvironmentCheck = (
  url: string,
  credentials: BrokerCredentials,
  environment: EnvironmentName,
) => Promise<void>;

export type MarkerVerdict =
  { isOwnBroker: true } | { isOwnBroker: false; reason: string };

export function judgeBrokerMarker(
  payload: Buffer,
  environment: EnvironmentName,
): MarkerVerdict {
  const json = parseJson(payload);
  if (json.ok === false) {
    return { isOwnBroker: false, reason: `its marker is ${json.reason}` };
  }
  const { schema, environment: markedEnvironment } = json.value;
  if (schema !== BROKER_ENVIRONMENT_MARKER_SCHEMA) {
    return {
      isOwnBroker: false,
      reason: `its marker has schema ${String(schema)}, not ${BROKER_ENVIRONMENT_MARKER_SCHEMA}`,
    };
  }
  if (markedEnvironment !== environment) {
    return {
      isOwnBroker: false,
      reason: `its marker names environment ${String(markedEnvironment)}, not ${environment}`,
    };
  }
  return { isOwnBroker: true };
}

// A probe of its own, with no will and no publish: a virtual server's will on a real broker would fail every real node safe.
export async function confirmBrokerEnvironment(
  url: string,
  credentials: BrokerCredentials,
  environment: EnvironmentName,
  timeoutMs = BROKER_ENVIRONMENT_CHECK_TIMEOUT_MS,
): Promise<void> {
  const client = connect(url, buildProbeOptions(credentials, timeoutMs));
  try {
    const verdict = await rejectAfter(
      readMarker(client, environment),
      timeoutMs,
      `no retained ${BROKER_ENVIRONMENT_MARKER_TOPIC} arrived within ${timeoutMs}ms`,
    );
    if (verdict.isOwnBroker === false) {
      throw new BrokerEnvironmentRefusedError(verdict.reason);
    }
  } catch (error: unknown) {
    throw toRefusal(error);
  } finally {
    client.end(true);
  }
}

function buildProbeOptions(
  credentials: BrokerCredentials,
  timeoutMs: number,
): IClientOptions {
  return {
    clientId: `${credentials.clientId}-environment-check`,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: timeoutMs,
    ...(credentials.username ? { username: credentials.username } : {}),
    ...(credentials.password ? { password: credentials.password } : {}),
  };
}

function readMarker(
  client: MqttClient,
  environment: EnvironmentName,
): Promise<MarkerVerdict> {
  return new Promise<MarkerVerdict>((resolve, reject) => {
    client.on('message', (topic, payload) => {
      if (topic === BROKER_ENVIRONMENT_MARKER_TOPIC) {
        resolve(judgeBrokerMarker(payload, environment));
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
    BROKER_ENVIRONMENT_MARKER_TOPIC,
    CHECK_SUBSCRIBE_OPTIONS,
  );
  if (grants.some((grant) => grant.qos === SUBSCRIBE_FAILURE_QOS)) {
    throw new Error(
      `the broker refused a subscription to ${BROKER_ENVIRONMENT_MARKER_TOPIC}, so it is not a virtual environment's broker`,
    );
  }
}

function toRefusal(error: unknown): BrokerEnvironmentRefusedError {
  if (error instanceof BrokerEnvironmentRefusedError) return error;
  return new BrokerEnvironmentRefusedError(describeError(error));
}

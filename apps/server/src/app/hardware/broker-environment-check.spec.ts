import { EventEmitter } from 'node:events';
import { connect } from 'mqtt';
import {
  BROKER_ENVIRONMENT_MARKER_SCHEMA,
  BROKER_ENVIRONMENT_MARKER_TOPIC,
} from '@tempestas/domain';
import {
  BROKER_ENVIRONMENT_CHECK_TIMEOUT_MS,
  BrokerEnvironmentRefusedError,
  confirmBrokerEnvironment,
  judgeBrokerMarker,
} from './broker-environment-check';

vi.mock('mqtt', () => ({ connect: vi.fn() }));

const STAGING_MARKER = {
  schema: BROKER_ENVIRONMENT_MARKER_SCHEMA,
  environment: 'staging',
};
const SUBSCRIBE_FAILURE = 128;
const CREDENTIALS = {
  clientId: 'tempestas-server-42',
  username: 'tempestas-server',
  password: 'staging-password',
};

class ProbedBroker extends EventEmitter {
  grantedQos = 1;
  readonly subscribeAsync = vi.fn(async (topic: string) => [
    { topic, qos: this.grantedQos },
  ]);
  readonly end = vi.fn();

  accept(): void {
    this.emit('connect');
  }

  deliverRetained(payload: unknown): void {
    this.emit('message', BROKER_ENVIRONMENT_MARKER_TOPIC, toBuffer(payload));
  }
}

function toBuffer(payload: unknown): Buffer {
  return Buffer.from(
    typeof payload === 'string' ? payload : JSON.stringify(payload),
  );
}

async function settlePendingWork(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe('judgeBrokerMarker', () => {
  it('accepts a marker naming its own environment', () => {
    expect(judgeBrokerMarker(toBuffer(STAGING_MARKER), 'staging')).toEqual({
      isOwnBroker: true,
    });
  });

  it.each([
    ['not JSON', 'staging', 'its marker is payload is not valid JSON'],
    [
      'another schema',
      { ...STAGING_MARKER, schema: 'brokerEnvironment/2' },
      'its marker has schema brokerEnvironment/2, not brokerEnvironment/1',
    ],
    [
      'production',
      { ...STAGING_MARKER, environment: 'production' },
      'its marker names environment production, not staging',
    ],
    [
      'another virtual environment',
      { ...STAGING_MARKER, environment: 'layout-trial' },
      'its marker names environment layout-trial, not staging',
    ],
    [
      'unnamed',
      { schema: BROKER_ENVIRONMENT_MARKER_SCHEMA },
      'its marker names environment undefined, not staging',
    ],
  ])('refuses a marker that is %s', (_description, payload, reason) => {
    expect(judgeBrokerMarker(toBuffer(payload), 'staging')).toEqual({
      isOwnBroker: false,
      reason,
    });
  });
});

describe('confirmBrokerEnvironment', () => {
  let broker: ProbedBroker;

  beforeEach(() => {
    broker = new ProbedBroker();
    vi.mocked(connect).mockReturnValue(
      broker as unknown as ReturnType<typeof connect>,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // A will registered by the probe would, on a real broker, tell every real node the server is gone.
  it('probes with no will and no reconnect, under its own client id', () => {
    void confirmBrokerEnvironment(
      'mqtt://127.0.0.1:1893',
      CREDENTIALS,
      'staging',
    ).catch(() => undefined);

    expect(connect).toHaveBeenCalledWith('mqtt://127.0.0.1:1893', {
      clientId: 'tempestas-server-42-environment-check',
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: BROKER_ENVIRONMENT_CHECK_TIMEOUT_MS,
      username: 'tempestas-server',
      password: 'staging-password',
    });
  });

  it('resolves on a broker marked for its environment, then disconnects the probe', async () => {
    const checking = confirmBrokerEnvironment(
      'mqtt://staging',
      CREDENTIALS,
      'staging',
    );
    broker.accept();
    await settlePendingWork();
    broker.deliverRetained(STAGING_MARKER);

    await expect(checking).resolves.toBeUndefined();
    expect(broker.subscribeAsync).toHaveBeenCalledWith(
      BROKER_ENVIRONMENT_MARKER_TOPIC,
      { qos: 1 },
    );
    expect(broker.end).toHaveBeenCalled();
  });

  it('refuses a real broker that refuses the marker subscription', async () => {
    broker.grantedQos = SUBSCRIBE_FAILURE;
    const checking = confirmBrokerEnvironment(
      'mqtt://elantris',
      CREDENTIALS,
      'staging',
    );
    broker.accept();

    await expect(checking).rejects.toThrow(
      `the broker refused a subscription to ${BROKER_ENVIRONMENT_MARKER_TOPIC}, so it is not a virtual environment's broker`,
    );
    expect(broker.end).toHaveBeenCalled();
  });

  it('refuses a broker that grants the subscription but carries no marker', async () => {
    vi.useFakeTimers();
    const checking = confirmBrokerEnvironment(
      'mqtt://elantris',
      CREDENTIALS,
      'staging',
    );
    const refused = expect(checking).rejects.toThrow(
      `no retained ${BROKER_ENVIRONMENT_MARKER_TOPIC} arrived within ${BROKER_ENVIRONMENT_CHECK_TIMEOUT_MS}ms`,
    );
    broker.accept();

    await vi.advanceTimersByTimeAsync(BROKER_ENVIRONMENT_CHECK_TIMEOUT_MS);

    await refused;
  });

  it("refuses another virtual environment's broker, not only production's", async () => {
    const checking = confirmBrokerEnvironment(
      'mqtt://layout-trial',
      CREDENTIALS,
      'staging',
    );
    broker.accept();
    await settlePendingWork();
    broker.deliverRetained({ ...STAGING_MARKER, environment: 'layout-trial' });

    await expect(checking).rejects.toBeInstanceOf(
      BrokerEnvironmentRefusedError,
    );
  });

  // A virtual environment's own credentials, by construction, do not exist on a real broker.
  it('refuses a broker that turns its credentials away', async () => {
    const checking = confirmBrokerEnvironment(
      'mqtt://elantris',
      CREDENTIALS,
      'staging',
    );
    broker.emit('error', new Error('Connection refused: Not authorized'));

    await expect(checking).rejects.toThrow(
      'the broker refused the connection: Connection refused: Not authorized',
    );
  });
});

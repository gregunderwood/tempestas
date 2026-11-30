import { EventEmitter } from 'node:events';
import { connect } from 'mqtt';
import {
  TWIN_BROKER_MARKER_SCHEMA,
  TWIN_BROKER_MARKER_TOPIC,
} from '@tempestas/domain';
import {
  TWIN_BROKER_CHECK_TIMEOUT_MS,
  TwinBrokerRefusedError,
  confirmTwinBroker,
  judgeTwinBrokerMarker,
} from './twin-broker-check';

vi.mock('mqtt', () => ({ connect: vi.fn() }));

const TWIN_MARKER = { schema: TWIN_BROKER_MARKER_SCHEMA, environment: 'twin' };
const SUBSCRIBE_FAILURE = 128;
const CREDENTIALS = {
  clientId: 'tempestas-server-42',
  username: 'tempestas-server',
  password: 'twin-password',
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
    this.emit('message', TWIN_BROKER_MARKER_TOPIC, toBuffer(payload));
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

describe('judgeTwinBrokerMarker', () => {
  it("accepts the twin's marker", () => {
    expect(judgeTwinBrokerMarker(toBuffer(TWIN_MARKER))).toEqual({
      isTwinBroker: true,
    });
  });

  it.each([
    ['not JSON', 'twin', 'its marker is payload is not valid JSON'],
    [
      'another schema',
      { ...TWIN_MARKER, schema: 'brokerEnvironment/2' },
      'its marker has schema brokerEnvironment/2, not brokerEnvironment/1',
    ],
    [
      'production',
      { ...TWIN_MARKER, environment: 'production' },
      'its marker names environment production, not twin',
    ],
  ])('refuses a marker that is %s', (_description, payload, reason) => {
    expect(judgeTwinBrokerMarker(toBuffer(payload))).toEqual({
      isTwinBroker: false,
      reason,
    });
  });
});

describe('confirmTwinBroker', () => {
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
    void confirmTwinBroker('mqtt://127.0.0.1:1893', CREDENTIALS).catch(
      () => undefined,
    );

    expect(connect).toHaveBeenCalledWith('mqtt://127.0.0.1:1893', {
      clientId: 'tempestas-server-42-twin-check',
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: TWIN_BROKER_CHECK_TIMEOUT_MS,
      username: 'tempestas-server',
      password: 'twin-password',
    });
  });

  it("resolves on a twin's broker, then disconnects the probe", async () => {
    const checking = confirmTwinBroker('mqtt://twin', CREDENTIALS);
    broker.accept();
    await settlePendingWork();
    broker.deliverRetained(TWIN_MARKER);

    await expect(checking).resolves.toBeUndefined();
    expect(broker.subscribeAsync).toHaveBeenCalledWith(
      TWIN_BROKER_MARKER_TOPIC,
      { qos: 1 },
    );
    expect(broker.end).toHaveBeenCalled();
  });

  it('refuses a real broker, whose ACL grants nobody the marker', async () => {
    broker.grantedQos = SUBSCRIBE_FAILURE;
    const checking = confirmTwinBroker('mqtt://elantris', CREDENTIALS);
    broker.accept();

    await expect(checking).rejects.toThrow(
      `the broker refused a subscription to ${TWIN_BROKER_MARKER_TOPIC}, which only a twin's broker grants`,
    );
    expect(broker.end).toHaveBeenCalled();
  });

  it('refuses a broker that grants the subscription but carries no marker', async () => {
    vi.useFakeTimers();
    const checking = confirmTwinBroker('mqtt://elantris', CREDENTIALS);
    const refused = expect(checking).rejects.toThrow(
      `no retained ${TWIN_BROKER_MARKER_TOPIC} arrived within ${TWIN_BROKER_CHECK_TIMEOUT_MS}ms`,
    );
    broker.accept();

    await vi.advanceTimersByTimeAsync(TWIN_BROKER_CHECK_TIMEOUT_MS);

    await refused;
  });

  it('refuses a broker that names another environment in the marker', async () => {
    const checking = confirmTwinBroker('mqtt://elantris', CREDENTIALS);
    broker.accept();
    await settlePendingWork();
    broker.deliverRetained({ ...TWIN_MARKER, environment: 'production' });

    await expect(checking).rejects.toBeInstanceOf(TwinBrokerRefusedError);
  });

  // The twin's own credentials, by construction, do not exist on a real broker.
  it('refuses a broker that turns its credentials away', async () => {
    const checking = confirmTwinBroker('mqtt://elantris', CREDENTIALS);
    broker.emit('error', new Error('Connection refused: Not authorized'));

    await expect(checking).rejects.toThrow(
      'the broker refused the connection: Connection refused: Not authorized',
    );
  });
});

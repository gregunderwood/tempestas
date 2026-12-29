import { EventEmitter } from 'node:events';
import { AgentApp, MQTT_SCHEMAS, mqttTopics } from '@tempestas/domain';
import { vi } from 'vitest';

interface PendingSubscription {
  acknowledge: () => void;
  refuse: (error: Error) => void;
}

export class FakeBrokerClient extends EventEmitter {
  readonly publishedTopics: string[] = [];
  readonly publishedServerStates: string[] = [];
  readonly publishedHelloRequests: Record<string, unknown>[] = [];
  connected = false;
  private readonly pendingSubscriptions: PendingSubscription[] = [];

  readonly subscribeAsync = vi.fn(
    () =>
      new Promise<void>((acknowledge, refuse) => {
        this.pendingSubscriptions.push({ acknowledge, refuse });
      }),
  );

  readonly publishAsync = vi.fn(async (topic: string, payload: string) => {
    this.publishedTopics.push(topic);
    if (topic === mqttTopics.serverStatus) {
      this.publishedServerStates.push(JSON.parse(payload).state);
    }
    if (topic === mqttTopics.helloRequest) {
      this.publishedHelloRequests.push(JSON.parse(payload));
    }
  });

  readonly publish = vi.fn();

  readonly endAsync = vi.fn(async () => undefined);

  connectToBroker(): void {
    this.connected = true;
    this.emit('connect');
  }

  loseConnection(): void {
    this.connected = false;
    this.takeOldestSubscription().refuse(new Error('Connection closed'));
    this.emit('close');
  }

  loseConnectionWithNothingPending(): void {
    this.connected = false;
    this.emit('close');
  }

  acknowledgeSubscribe(): void {
    this.takeOldestSubscription().acknowledge();
  }

  refuseSubscribe(error: Error): void {
    this.takeOldestSubscription().refuse(error);
  }

  private takeOldestSubscription(): PendingSubscription {
    const oldest = this.pendingSubscriptions.shift();
    if (!oldest) throw new Error('No subscribe is waiting for its SUBACK');
    return oldest;
  }

  deliver(topic: string, payload: unknown): void {
    this.emit('message', topic, Buffer.from(JSON.stringify(payload)), {
      retain: false,
    });
  }

  // Live, as a subscriber already connected hears a clear: the broker sets retain only on a replay.
  deliverRetainedClear(topic: string): void {
    this.emit('message', topic, Buffer.alloc(0), { retain: false });
  }

  hasAnnouncedServerStatus(): boolean {
    return this.publishedServerStates.length > 0;
  }
}

export function buildHelloPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schema: MQTT_SCHEMAS.hello,
    node: 'patji',
    ts: new Date().toISOString(),
    kind: 'rpi',
    agentName: AgentApp.Linux,
    agentVersion: '1.2.0',
    bootId: 'boot-1',
    capabilities: { contractVersion: 1, contractMinor: 2 },
    ...overrides,
  };
}

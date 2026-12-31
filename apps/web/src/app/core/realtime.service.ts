import { Injectable, OnDestroy, signal } from '@angular/core';
import { io, type Socket } from 'socket.io-client';
import {
  REALTIME_EVENTS,
  buildSensorKey,
  type CalibrationsChanged,
  type Device,
  type Node,
  type Reading,
  type RulesCycle,
  type EnvironmentName,
  type EnvironmentNotice,
  type SystemStatus,
  type WaitingMachinesChanged,
  type Zone,
} from '@tempestas/domain';
import {
  storeDevicePush,
  type NumberedPush,
  type PushedDevice,
} from './device-pushes';
import { recordEntityPush, type PushedEntities } from './entity-pushes';
import { isFollowing } from '../shared/leadership';

const SOCKET_TRANSPORTS = ['websocket', 'polling'];

/** Every calibration as one push left them, with when it arrived. */
export interface PushedCalibrations extends CalibrationsChanged {
  receivedAt: number;
}

/** Every machine waiting to join as one push left them, with when it arrived. */
export interface PushedWaitingMachines extends WaitingMachinesChanged {
  receivedAt: number;
}

// Network delay makes this read slightly low, which ages a timestamp by milliseconds too few.
export function measureServerClockOffset(
  status: SystemStatus,
  receivedAt: number,
): number {
  const offset = Date.parse(status.sentAt) - receivedAt;
  // A status without a readable sentAt would make every age NaN and silence the stall alert.
  return Number.isFinite(offset) ? offset : 0;
}

// Device state arrives as a patch on what the API said, since a socket message can always be missed.
@Injectable({ providedIn: 'root' })
export class RealtimeService implements OnDestroy {
  readonly readings = signal<Record<string, Reading>>({});
  readonly status = signal<SystemStatus | null>(null);
  readonly connected = signal(false);
  readonly reconnectCount = signal(0);
  readonly devicePushes = signal<ReadonlyMap<string, PushedDevice>>(new Map());
  // Every push in arrival order, so two switches of one relay between reads are both seen.
  readonly recentDevicePushes = signal<readonly NumberedPush[]>([]);
  readonly nodePushes = signal<PushedEntities<Node>>(new Map());
  readonly zonePushes = signal<PushedEntities<Zone>>(new Map());
  readonly latestRulesCycle = signal<RulesCycle | null>(null);
  readonly calibrationsPush = signal<PushedCalibrations | null>(null);
  readonly waitingMachinesPush = signal<PushedWaitingMachines | null>(null);
  readonly serverClockOffsetMilliseconds = signal(0);
  // Kept across a disconnect: a virtual environment does not stop being one while its socket is down.
  readonly environmentName = signal<EnvironmentName | null>(null);
  readonly isReplay = signal(false);

  private socket?: Socket;
  private hasConnectedBefore = false;

  connect(): void {
    if (this.socket) return;
    const socket = io({ transports: SOCKET_TRANSPORTS });
    this.socket = socket;

    socket.on('connect', () => this.recordConnect());
    socket.on('disconnect', () => this.connected.set(false));
    socket.on(REALTIME_EVENTS.readingLatest, (reading: Reading) =>
      this.recordReading(reading),
    );
    socket.on(REALTIME_EVENTS.deviceState, (device: Device) =>
      storeDevicePush(this, device, Date.now()),
    );
    socket.on(REALTIME_EVENTS.nodeState, (node: Node) =>
      this.nodePushes.update((pushes) =>
        recordEntityPush(pushes, node, Date.now()),
      ),
    );
    socket.on(REALTIME_EVENTS.zoneState, (zone: Zone) =>
      this.zonePushes.update((pushes) =>
        recordEntityPush(pushes, zone, Date.now()),
      ),
    );
    socket.on(REALTIME_EVENTS.systemStatus, (status: SystemStatus) =>
      this.recordStatus(status),
    );
    socket.on(REALTIME_EVENTS.rulesCycle, (cycle: RulesCycle) =>
      this.latestRulesCycle.set(cycle),
    );
    socket.on(REALTIME_EVENTS.environment, (notice: EnvironmentNotice) =>
      this.recordEnvironment(notice),
    );
    socket.on(
      REALTIME_EVENTS.calibrationChanged,
      (changed: CalibrationsChanged) =>
        this.calibrationsPush.set({ ...changed, receivedAt: Date.now() }),
    );
    socket.on(
      REALTIME_EVENTS.waitingMachinesChanged,
      (changed: WaitingMachinesChanged) =>
        this.waitingMachinesPush.set({ ...changed, receivedAt: Date.now() }),
    );
  }

  ngOnDestroy(): void {
    this.socket?.close();
    this.socket = undefined;
  }

  private recordEnvironment(notice: EnvironmentNotice): void {
    this.environmentName.set(notice.environment);
    this.isReplay.set(notice.isReplay);
  }

  private recordConnect(): void {
    if (this.hasConnectedBefore) {
      this.reconnectCount.update((count) => count + 1);
    }
    this.hasConnectedBefore = true;
    this.connected.set(true);
  }

  private recordReading(reading: Reading): void {
    this.readings.update((readings) => ({
      ...readings,
      [buildSensorKey(reading)]: reading,
    }));
  }

  private recordStatus(status: SystemStatus): void {
    this.status.set(status);
    this.serverClockOffsetMilliseconds.set(
      measureServerClockOffset(status, Date.now()),
    );
    // The server forgets its cycle when it stops leading but sends no event saying so.
    if (isFollowing(status)) this.latestRulesCycle.set(null);
  }
}

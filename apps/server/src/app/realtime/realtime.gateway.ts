import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import {
  REALTIME_EVENTS,
  buildSensorKey,
  type CalibrationsChanged,
  type Device,
  type Node,
  type Reading,
  type ReleaseStatus,
  type RulesCycle,
  type SystemStatus,
  type UnsentSystemStatus,
  type WaitingMachinesChanged,
  type Zone,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { LAN_ORIGINS } from '../common/lan-origins';
import { EnvironmentSetting } from '../common/environment-setting';

@WebSocketGateway({ cors: { origin: LAN_ORIGINS } })
export class RealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  private server?: Server;

  // Per sensor: replayed per node, a new dashboard would show one probe per node until the others spoke.
  private lastReadingBySensor = new Map<string, Reading>();
  private lastStatus: UnsentSystemStatus | null = null;
  private releaseStatus: ReleaseStatus | null = null;
  private latestRulesCycle: RulesCycle | null = null;
  private connectedClientCount = 0;

  constructor(
    private readonly clock: Clock,
    private readonly environment: EnvironmentSetting,
  ) {}

  handleConnection(client: Socket): void {
    this.connectedClientCount += 1;
    this.replayCurrentPicture(client);
    this.logger.debug(`Client connected (${this.connectedClientCount} total)`);
  }

  handleDisconnect(): void {
    this.connectedClientCount = Math.max(0, this.connectedClientCount - 1);
    this.logger.debug(
      `Client disconnected (${this.connectedClientCount} remaining)`,
    );
  }

  publishReading(reading: Reading): void {
    this.lastReadingBySensor.set(buildSensorKey(reading), reading);
    this.emit(REALTIME_EVENTS.readingLatest, reading);
  }

  // Not cached: GET /api/devices is authoritative, and a replayed copy could contradict it.
  publishDeviceState(device: Device): void {
    this.emit(REALTIME_EVENTS.deviceState, device);
  }

  // Not cached either: GET /api/nodes is authoritative, as for devices.
  publishNodeState(node: Node): void {
    this.emit(REALTIME_EVENTS.nodeState, node);
  }

  // Not cached either: GET /api/zones is authoritative.
  publishZoneState(zone: Zone): void {
    this.emit(REALTIME_EVENTS.zoneState, zone);
  }

  // Not cached either: GET /api/calibrations is authoritative.
  publishCalibrationsChanged(changed: CalibrationsChanged): void {
    this.emit(REALTIME_EVENTS.calibrationChanged, changed);
  }

  // Not cached either: GET /api/machines is authoritative.
  publishWaitingMachines(changed: WaitingMachinesChanged): void {
    this.emit(REALTIME_EVENTS.waitingMachinesChanged, changed);
  }

  publishSystemStatus(status: UnsentSystemStatus): void {
    this.lastStatus = status;
    this.emit(REALTIME_EVENTS.systemStatus, this.stampSentAt(status));
  }

  // Pushed at once, not at the next rules cycle, so Sync now's outcome reaches the page as soon as it is read.
  publishReleaseStatus(release: ReleaseStatus): void {
    this.releaseStatus = release;
    if (this.lastStatus) {
      this.emit(
        REALTIME_EVENTS.systemStatus,
        this.stampSentAt(this.lastStatus),
      );
    }
  }

  publishRulesCycle(cycle: RulesCycle): void {
    this.latestRulesCycle = cycle;
    this.emit(REALTIME_EVENTS.rulesCycle, cycle);
  }

  forgetRulesCycle(): void {
    this.latestRulesCycle = null;
  }

  countConnectedClients(): number {
    return this.connectedClientCount;
  }

  private replayCurrentPicture(client: Socket): void {
    client.emit(REALTIME_EVENTS.environment, {
      environment: this.environment.name,
      isReplay: this.environment.isReplay,
    });
    for (const reading of this.lastReadingBySensor.values()) {
      client.emit(REALTIME_EVENTS.readingLatest, reading);
    }
    if (this.lastStatus) {
      client.emit(
        REALTIME_EVENTS.systemStatus,
        this.stampSentAt(this.lastStatus),
      );
    }
    if (this.latestRulesCycle) {
      client.emit(REALTIME_EVENTS.rulesCycle, this.latestRulesCycle);
    }
  }

  private stampSentAt(status: UnsentSystemStatus): SystemStatus {
    return {
      ...status,
      release: this.releaseStatus,
      sentAt: this.clock.now().toISOString(),
    };
  }

  // Never throws: every caller is mid-way through an ingest, a relay write or an evaluation.
  private emit(event: string, payload: unknown): void {
    try {
      this.server?.emit(event, payload);
    } catch (error: unknown) {
      this.logger.warn(`Failed to emit ${event}: ${describeError(error)}`);
    }
  }
}

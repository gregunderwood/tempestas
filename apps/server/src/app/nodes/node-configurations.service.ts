import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { In, Repository } from 'typeorm';
import { Subject, Subscription, type Observable } from 'rxjs';
import {
  ApiErrorCode,
  NodeConfigurationOutcome,
  isSameConfiguration,
  type BoardSettings,
  type NodeConfigurationRequest,
  type NodeConfigurationSend,
  type NodeConfigurationSummary,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { DeviceEntity } from '../devices/models';
import {
  HardwareService,
  type NodeConfigOrder,
  type NodeConfigResultReport,
} from '../hardware/hardware.service';
import { translateHardwareError } from '../hardware/hardware-http-error';
import { SensorReadingEntity } from '../readings/models';
import { NodeConfigurationEntity, NodeEntity } from './models';
import {
  applyResult,
  buildConfigurationLines,
  buildIntendedConfiguration,
  findRunningSend,
  findSendRefusal,
  findStrandedBootLevels,
  isAwaitedAnswer,
  isUnanswered,
  isUpToDate,
  markUnanswered,
  markUnconfirmed,
  nextRevision,
  readBoardSettings,
  readDeadMan,
  readSensorSettings,
  toNodeConfigurationSend,
} from './node-configuration-rules';
import { isNodeOnlineNow } from './node-liveness';

export const UNANSWERED_CONFIGURATION_SWEEP_MS = 30_000;

export interface ConfigurationCandidate {
  node: NodeEntity;
  isOnline: boolean;
}

interface SendHistory {
  lastSend: NodeConfigurationEntity | null;
  /** Newest first. */
  sendsById: Map<string, NodeConfigurationEntity>;
}

@Injectable()
export class NodeConfigurationsService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(NodeConfigurationsService.name);
  private readonly subscriptions = new Subscription();
  private readonly changes = new Subject<string>();
  private queue: Promise<unknown> = Promise.resolve();

  /** The id of a node whose configuration summary changed. */
  readonly changes$: Observable<string> = this.changes.asObservable();

  constructor(
    @InjectRepository(NodeEntity)
    private readonly nodes: Repository<NodeEntity>,
    @InjectRepository(NodeConfigurationEntity)
    private readonly sends: Repository<NodeConfigurationEntity>,
    @InjectRepository(DeviceEntity)
    private readonly devices: Repository<DeviceEntity>,
    @InjectRepository(SensorReadingEntity)
    private readonly readings: Repository<SensorReadingEntity>,
    private readonly hardware: HardwareService,
    private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.subscriptions.add(
      this.hardware.nodeConfigResults$.subscribe((result) =>
        this.runLogged('record a configuration result', () =>
          this.recordResult(result),
        ),
      ),
    );
  }

  onModuleDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  send(nodeId: string, confirmed: NodeConfigurationRequest): Promise<void> {
    return this.runSerially(async () => {
      const node = await this.findNode(nodeId);
      const intended = await this.buildSendable(node);
      requireConfirmedConfiguration(node, intended, confirmed);
      const order: NodeConfigOrder = {
        id: randomUUID(),
        revision: nextRevision(
          await this.findLastRevision(node),
          node.configRevision,
        ),
        ...intended,
      };
      const send = await this.recordSent(node, order);
      await this.publishOrMarkUnanswered(node, order, send);
      this.logger.warn(
        `Sent "${node.slug}" configuration revision ${order.revision}: ${order.lines.length} lines, sensor ${order.sensor.kind}, dead-man ${describeOrderedDeadMan(order)}, ${describeBoardSettings(order.boardSettings)} (${order.id})`,
      );
      this.changes.next(node.id);
    });
  }

  async findHistory(nodeId: string): Promise<NodeConfigurationSend[]> {
    const node = await this.findNode(nodeId);
    const newestFirst = await this.sends.find({
      where: { nodeId: node.id },
      order: { revision: 'DESC' },
    });
    return newestFirst.map(toNodeConfigurationSend);
  }

  async summarize(
    candidates: ConfigurationCandidate[],
  ): Promise<Map<string, NodeConfigurationSummary>> {
    const nodeIds = candidates.map((candidate) => candidate.node.id);
    const devicesByNode = await this.findDevicesByNode(nodeIds);
    const histories = await this.findHistories(nodeIds);
    return new Map(
      candidates.map(({ node, isOnline }) => {
        const lines = buildConfigurationLines(devicesByNode.get(node.id) ?? []);
        const history = histories.get(node.id);
        const sendsById: SendHistory['sendsById'] =
          history?.sendsById ?? new Map();
        const runningSend = findRunningSend(node, sendsById);
        const summary: NodeConfigurationSummary = {
          takesConfig: node.takesConfig,
          runningRevision: node.configRevision,
          settingsProblem: node.settingsProblem,
          sensor: readSensorSettings(node),
          lines,
          deadMan: readDeadMan(node),
          boardSettings: readBoardSettings(node),
          strandedBootLevels: findStrandedBootLevels(node, sendsById.values()),
          cannotSendBecause:
            findSendRefusal(node, lines, {
              isLeader: this.hardware.isLeader,
              isOnline,
            })?.message ?? null,
          lastSend: history?.lastSend
            ? toNodeConfigurationSend(history.lastSend)
            : null,
          runningSend: runningSend
            ? toNodeConfigurationSend(runningSend)
            : null,
          isUpToDate: isUpToDate(node, lines, runningSend),
        };
        return [node.id, summary];
      }),
    );
  }

  @Interval(UNANSWERED_CONFIGURATION_SWEEP_MS)
  sweepUnansweredSends(): Promise<void> {
    return this.runLogged('mark unanswered configurations', () =>
      this.markUnansweredSends(),
    );
  }

  private async buildSendable(
    node: NodeEntity,
  ): Promise<Required<NodeConfigurationRequest>> {
    const lines = buildConfigurationLines(
      await this.devices.find({ where: { nodeId: node.id } }),
    );
    const refusal = findSendRefusal(node, lines, {
      isLeader: this.hardware.isLeader,
      isOnline: await isNodeOnlineNow(node, this.readings, this.clock.now()),
    });
    if (refusal) throw new ConflictException(refusal);
    return buildIntendedConfiguration(node, lines);
  }

  // Saved before it is published, so a claim the node takes is never one nobody recorded.
  private recordSent(
    node: NodeEntity,
    order: NodeConfigOrder,
  ): Promise<NodeConfigurationEntity> {
    return this.sends.save(
      this.sends.create({
        id: order.id,
        nodeId: node.id,
        revision: order.revision,
        sensor: order.sensor,
        lines: order.lines,
        deadManS: order.deadManS,
        boardSettings: order.boardSettings,
        outcome: NodeConfigurationOutcome.Sent,
        reason: null,
        refusedPins: [],
        sentAt: this.clock.now(),
        answeredAt: null,
      }),
    );
  }

  // Kept even when the broker does not confirm it: a publish that timed out may still reach the node.
  private async publishOrMarkUnanswered(
    node: NodeEntity,
    order: NodeConfigOrder,
    send: NodeConfigurationEntity,
  ): Promise<void> {
    try {
      await this.hardware.sendNodeConfig(node.slug, order);
    } catch (error: unknown) {
      markUnconfirmed(send, error);
      await this.sends.save(send);
      this.changes.next(node.id);
      throw translateHardwareError(error);
    }
  }

  private async recordResult(result: NodeConfigResultReport): Promise<void> {
    const send = await this.findSendFrom(result);
    if (!send || !isAwaitedAnswer(send, result)) return;
    applyResult(send, result, this.clock.now());
    await this.sends.save(send);
    this.logResult(result);
    this.changes.next(send.nodeId);
  }

  private async markUnansweredSends(): Promise<void> {
    const now = this.clock.now();
    const awaiting = await this.sends.find({
      where: { outcome: NodeConfigurationOutcome.Sent },
    });
    for (const send of awaiting.filter((candidate) =>
      isUnanswered(candidate, now),
    )) {
      markUnanswered(send);
      await this.sends.save(send);
      this.logger.warn(`Configuration ${send.id}: ${send.reason}`);
      this.changes.next(send.nodeId);
    }
  }

  // The result topic carries the node's slug, so a node can only answer for its own configurations.
  private async findSendFrom(
    result: NodeConfigResultReport,
  ): Promise<NodeConfigurationEntity | null> {
    if (!isUUID(result.id)) return null;
    const send = await this.sends.findOne({
      where: { id: result.id },
      relations: { node: true },
    });
    if (!send || send.node.slug !== result.nodeId) {
      this.logger.debug(
        `Configuration result ${result.id} from "${result.nodeId}" matches nothing sent to it`,
      );
      return null;
    }
    return send;
  }

  private logResult(result: NodeConfigResultReport): void {
    if (result.accepted) {
      this.logger.log(
        `"${result.nodeId}" accepted configuration revision ${result.revision}`,
      );
      return;
    }
    const pins = result.refusedPins
      .map((refused) => `${refused.pin} (${refused.reason})`)
      .join(', ');
    this.logger.warn(
      `"${result.nodeId}" refused configuration revision ${result.revision}: ${result.reason ?? 'no reason given'}${pins ? `; pins ${pins}` : ''}`,
    );
  }

  private async findLastRevision(node: NodeEntity): Promise<number | null> {
    const last = await this.sends.findOne({
      where: { nodeId: node.id },
      order: { revision: 'DESC' },
    });
    return last?.revision ?? null;
  }

  private async findDevicesByNode(
    nodeIds: string[],
  ): Promise<Map<string, DeviceEntity[]>> {
    if (nodeIds.length === 0) return new Map();
    const devices = await this.devices.find({
      where: { nodeId: In(nodeIds) },
    });
    const devicesByNode = new Map<string, DeviceEntity[]>();
    for (const device of devices) {
      devicesByNode.set(device.nodeId, [
        ...(devicesByNode.get(device.nodeId) ?? []),
        device,
      ]);
    }
    return devicesByNode;
  }

  // Every row: a node gains one only when a person confirms a send, so this stays small.
  private async findHistories(
    nodeIds: string[],
  ): Promise<Map<string, SendHistory>> {
    if (nodeIds.length === 0) return new Map();
    const newestFirst = await this.sends.find({
      where: { nodeId: In(nodeIds) },
      order: { revision: 'DESC' },
    });
    const histories = new Map<string, SendHistory>();
    for (const send of newestFirst) {
      const history = histories.get(send.nodeId) ?? {
        lastSend: send,
        sendsById: new Map(),
      };
      history.sendsById.set(send.id, send);
      histories.set(send.nodeId, history);
    }
    return histories;
  }

  private async findNode(id: string): Promise<NodeEntity> {
    const node = await this.nodes.findOne({ where: { id } });
    if (!node) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message: `Agent ${id} not found`,
      });
    }
    return node;
  }

  // One at a time, so two quick presses cannot both take the same revision.
  private runSerially<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private runLogged(action: string, task: () => Promise<void>): Promise<void> {
    return this.runSerially(task).catch((error: unknown) => {
      this.logger.error(`Could not ${action}: ${describeError(error)}`);
    });
  }
}

function describeOrderedDeadMan({ deadManS }: NodeConfigOrder): string {
  return deadManS === null ? "the agent's default" : `${deadManS} s`;
}

// Its lines decide the levels written into the boot file, so the log names both.
function describeBoardSettings(settings: BoardSettings | null): string {
  if (!settings) return 'no board settings';
  const oneWire =
    settings.oneWirePin === null ? 'off' : `on BCM ${settings.oneWirePin}`;
  return `I2C ${settings.isI2cOn ? 'on' : 'off'}, 1-wire ${oneWire}, a boot level for each line`;
}

// What the page showed can change while the confirmation is open, by another browser or a device edit.
function requireConfirmedConfiguration(
  node: NodeEntity,
  intended: NodeConfigurationRequest,
  confirmed: NodeConfigurationRequest,
): void {
  if (isSameConfiguration(intended, confirmed)) return;
  throw new ConflictException({
    code: ApiErrorCode.ConfigurationChanged,
    message: `"${node.slug}"'s configuration changed since it was shown. Check the page and confirm again.`,
  });
}

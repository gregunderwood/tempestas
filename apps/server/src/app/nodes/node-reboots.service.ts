import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { Subject, type Observable } from 'rxjs';
import {
  ApiErrorCode,
  NodeRebootOutcome,
  NodeStatus,
  type OrderedReboot,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import {
  HardwareError,
  HardwareService,
  UnconfirmedCommandError,
} from '../hardware/hardware.service';
import { translateHardwareError } from '../hardware/hardware-http-error';
import { SensorReadingEntity } from '../readings/models';
import { NodeEntity, NodeRebootEntity } from './models';
import { isNodeOnlineNow } from './node-liveness';

/** A Zero W takes about a minute and a half to come back; a filesystem check takes longer. */
export const REBOOT_ANSWER_TIMEOUT_MS = 5 * 60_000;
export const UNANSWERED_REBOOT_SWEEP_MS = 30_000;

@Injectable()
export class NodeRebootsService implements OnModuleInit {
  private readonly logger = new Logger(NodeRebootsService.name);
  private readonly changes = new Subject<string>();
  private readonly awaitedOrders = new Map<string, NodeRebootEntity>();
  private queue: Promise<unknown> = Promise.resolve();

  /** The id of a node whose last reboot changed. */
  readonly changes$: Observable<string> = this.changes.asObservable();

  constructor(
    @InjectRepository(NodeEntity)
    private readonly nodes: Repository<NodeEntity>,
    @InjectRepository(NodeRebootEntity)
    private readonly reboots: Repository<NodeRebootEntity>,
    @InjectRepository(SensorReadingEntity)
    private readonly readings: Repository<SensorReadingEntity>,
    private readonly hardware: HardwareService,
    private readonly clock: Clock,
  ) {}

  async onModuleInit(): Promise<void> {
    const unansweredSince = new Date(
      this.clock.now().getTime() - REBOOT_ANSWER_TIMEOUT_MS,
    );
    const oldestFirst = await this.reboots.find({
      where: { orderedAt: MoreThan(unansweredSince) },
      order: { orderedAt: 'ASC' },
    });
    for (const reboot of oldestFirst) {
      this.awaitedOrders.set(reboot.nodeId, reboot);
    }
  }

  order(nodeId: string, shownHostBootId: string | null): Promise<void> {
    return this.runSerially(async () => {
      const node = await this.findNode(nodeId);
      await this.refuseUnlessRebootable(node);
      refuseStalePage(node, shownHostBootId);
      await this.refuseWhileRebooting(node);
      const reboot = await this.recordOrder(node);
      this.awaitedOrders.set(node.id, reboot);
      await this.publish(node, reboot);
      this.logger.warn(`Ordered "${node.slug}" to reboot (${reboot.id})`);
      this.changes.next(node.id);
    });
  }

  async summarize(nodes: NodeEntity[]): Promise<Map<string, OrderedReboot>> {
    if (nodes.length === 0) return new Map();
    const oldestFirst = await this.reboots.find({
      where: { nodeId: In(nodes.map((node) => node.id)) },
      order: { orderedAt: 'ASC' },
    });
    const lastByNode = new Map(
      oldestFirst.map((reboot) => [reboot.nodeId, reboot]),
    );
    const now = this.clock.now();
    return new Map(
      nodes.flatMap((node) => {
        const reboot = lastByNode.get(node.id);
        return reboot ? [[node.id, describeReboot(node, reboot, now)]] : [];
      }),
    );
  }

  @Interval(UNANSWERED_REBOOT_SWEEP_MS)
  announceUnansweredReboots(): void {
    const now = this.clock.now();
    for (const [nodeId, reboot] of this.awaitedOrders) {
      if (!hasTimedOut(reboot, now)) continue;
      this.awaitedOrders.delete(nodeId);
      this.changes.next(nodeId);
    }
  }

  private async refuseUnlessRebootable(node: NodeEntity): Promise<void> {
    if (!this.hardware.isLeader) {
      throw buildRefusal(
        ApiErrorCode.ControllerIsFollower,
        'This server is a follower; only the leader reboots agents.',
      );
    }
    if (node.status !== NodeStatus.Admitted) {
      throw buildRefusal(
        ApiErrorCode.NodeNotAdmitted,
        `"${node.slug}" is not admitted.`,
      );
    }
    if (!node.board?.takesReboot) {
      throw buildRefusal(
        ApiErrorCode.NodeNotRebootable,
        `"${node.slug}" cannot be rebooted from here: its agent has no helper that can do it.`,
      );
    }
    if (!(await isNodeOnlineNow(node, this.readings, this.clock.now()))) {
      throw buildRefusal(
        ApiErrorCode.NodeOffline,
        `"${node.slug}" is offline.`,
      );
    }
  }

  private async refuseWhileRebooting(node: NodeEntity): Promise<void> {
    const lastReboot = (await this.summarize([node])).get(node.id);
    if (lastReboot?.outcome !== NodeRebootOutcome.Ordered) return;
    throw buildRefusal(
      ApiErrorCode.NodeNotRebootable,
      `"${node.slug}" was already told to reboot and has not come back yet.`,
    );
  }

  // Saved before it is published, so a reboot the node carries out is never one nobody recorded.
  private recordOrder(node: NodeEntity): Promise<NodeRebootEntity> {
    return this.reboots.save(
      this.reboots.create({
        id: randomUUID(),
        nodeId: node.id,
        orderedAt: this.clock.now(),
        hostBootIdBefore: node.board?.hostBootId ?? null,
      }),
    );
  }

  private async publish(
    node: NodeEntity,
    reboot: NodeRebootEntity,
  ): Promise<void> {
    try {
      await this.hardware.sendReboot(node.slug, reboot.id);
    } catch (error: unknown) {
      if (wasNeverSent(error)) await this.withdraw(reboot);
      this.changes.next(node.id);
      throw translateHardwareError(error);
    }
  }

  private async withdraw(reboot: NodeRebootEntity): Promise<void> {
    await this.reboots.delete({ id: reboot.id });
    this.awaitedOrders.delete(reboot.nodeId);
  }

  private async findNode(id: string): Promise<NodeEntity> {
    const node = await this.nodes.findOne({ where: { id } });
    if (node) return node;
    throw new NotFoundException({
      code: ApiErrorCode.NotFound,
      message: `Agent ${id} not found`,
    });
  }

  // One at a time, so a double press cannot order two.
  private runSerially<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

/** Read from the node's own hello: a new boot id means it rebooted, whatever became of the order. */
export function describeReboot(
  node: NodeEntity,
  reboot: NodeRebootEntity,
  now: Date,
): OrderedReboot {
  const refusal = findRefusal(node, reboot);
  const described = {
    id: reboot.id,
    orderedAt: reboot.orderedAt.toISOString(),
    reason: null,
  };
  if (hasNewHostBoot(node, reboot)) {
    return { ...described, outcome: NodeRebootOutcome.Rebooted };
  }
  if (refusal !== null) {
    return {
      ...described,
      outcome: NodeRebootOutcome.Refused,
      reason: refusal,
    };
  }
  return hasTimedOut(reboot, now)
    ? {
        ...described,
        outcome: NodeRebootOutcome.NoAnswer,
        reason: `it has not come back within ${REBOOT_ANSWER_TIMEOUT_MS / 60_000} minutes`,
      }
    : { ...described, outcome: NodeRebootOutcome.Ordered };
}

function refuseStalePage(
  node: NodeEntity,
  shownHostBootId: string | null,
): void {
  if ((node.board?.hostBootId ?? null) === shownHostBootId) return;
  throw buildRefusal(
    ApiErrorCode.NodeNotRebootable,
    `"${node.slug}" has started again since the page showed it. Check the page and confirm again.`,
  );
}

function wasNeverSent(error: unknown): boolean {
  return (
    error instanceof HardwareError &&
    !(error instanceof UnconfirmedCommandError)
  );
}

function hasNewHostBoot(node: NodeEntity, reboot: NodeRebootEntity): boolean {
  const hostBootId = node.board?.hostBootId ?? null;
  return (
    hostBootId !== null &&
    reboot.hostBootIdBefore !== null &&
    hostBootId !== reboot.hostBootIdBefore
  );
}

function findRefusal(
  node: NodeEntity,
  reboot: NodeRebootEntity,
): string | null {
  const answer = node.board?.rebootAnswer;
  if (!answer || answer.id !== reboot.id || answer.accepted) return null;
  return answer.reason ?? 'it gave no reason';
}

function hasTimedOut(reboot: NodeRebootEntity, now: Date): boolean {
  return now.getTime() - reboot.orderedAt.getTime() >= REBOOT_ANSWER_TIMEOUT_MS;
}

function buildRefusal(code: ApiErrorCode, message: string): ConflictException {
  return new ConflictException({ code, message });
}

import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { WaitingBoxState, type WaitingBox } from '@tempestas/domain';
import { BrokerLoginRequestService } from '../broker-logins/broker-login-request.service';
import { SystemClock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { mayHaveLogin, type WaitingBoxEntity } from './models';
import { WaitingBoxStore } from './waiting-box-store';

const SWEEP_INTERVAL_MILLISECONDS = 5_000;

/** The boxes added and not joined yet, and how each one leaves the list without leaving a login behind. */
@Injectable()
export class WaitingBoxes {
  private readonly logger = new Logger(WaitingBoxes.name);
  private isSweeping = false;
  private readonly boxIdsNotDiscarded = new Set<string>();

  constructor(
    private readonly store: WaitingBoxStore,
    private readonly brokerLogins: BrokerLoginRequestService,
    private readonly realtime: RealtimeGateway,
    private readonly clock: SystemClock,
  ) {}

  async list(): Promise<WaitingBox[]> {
    const boxes = await this.store.listWaiting(this.clock.now());
    return boxes.map(toWaitingBox);
  }

  async publish(): Promise<void> {
    this.realtime.publishWaitingBoxes({ boxes: await this.list() });
  }

  /** Forgets a box, with the login it may have been given and never used. */
  async discard(box: WaitingBoxEntity): Promise<void> {
    if (await this.store.deleteUnused(box.id)) return;
    const current = await this.store.find(box.id);
    if (current === null) return;
    if (await this.isLoginToRemove(current)) {
      await this.removeLogin(current.name);
    }
    await this.store.delete(current.id);
  }

  async removeLogin(boxName: string): Promise<void> {
    try {
      await this.brokerLogins.removeLogin('node', boxName);
    } catch (error: unknown) {
      if (!(error instanceof ConflictException)) throw error;
      this.logger.warn(
        `No broker login removed for ${boxName}: ${describeError(error)}`,
      );
    }
  }

  @Interval(SWEEP_INTERVAL_MILLISECONDS)
  async sweep(): Promise<void> {
    if (this.isSweeping) return;
    this.isSweeping = true;
    try {
      await this.discardFinished();
    } catch (error: unknown) {
      this.logger.warn(`Waiting boxes not tidied: ${describeError(error)}`);
    } finally {
      this.isSweeping = false;
    }
  }

  private async discardFinished(): Promise<void> {
    let hasDiscarded = false;
    for (const box of await this.findFinished()) {
      hasDiscarded = (await this.tryDiscard(box)) || hasDiscarded;
    }
    if (hasDiscarded) await this.publish();
  }

  // A box whose login cannot be removed is tried again at each sweep, so it warns once and holds up no other.
  private async tryDiscard(box: WaitingBoxEntity): Promise<boolean> {
    try {
      await this.discard(box);
      this.boxIdsNotDiscarded.delete(box.id);
      return true;
    } catch (error: unknown) {
      this.warnOnce(box, error);
      return false;
    }
  }

  private warnOnce(box: WaitingBoxEntity, error: unknown): void {
    if (this.boxIdsNotDiscarded.has(box.id)) return;
    this.boxIdsNotDiscarded.add(box.id);
    this.logger.warn(
      `Box ${box.name} not tidied away, and will be tried again: ${describeError(error)}`,
    );
  }

  private async findFinished(): Promise<WaitingBoxEntity[]> {
    const now = this.clock.now();
    const finished: WaitingBoxEntity[] = [];
    for (const box of await this.store.listAll()) {
      if (hasExpiredUnused(box, now) || (await this.hasSaidHello(box))) {
        finished.push(box);
      }
    }
    return finished;
  }

  // A node of that name is running on its login, so only the record goes.
  private async isLoginToRemove(box: WaitingBoxEntity): Promise<boolean> {
    return mayHaveLogin(box) && !(await this.store.hasNodeNamed(box.name));
  }

  private hasSaidHello(box: WaitingBoxEntity): Promise<boolean> {
    return this.store.hasNodeNamed(box.name);
  }
}

export function toWaitingBox(box: WaitingBoxEntity): WaitingBox {
  return {
    id: box.id,
    name: box.name,
    kind: box.kind,
    state:
      box.codeUsedAt === null
        ? WaitingBoxState.AwaitingCommand
        : WaitingBoxState.AwaitingHello,
    createdAt: box.createdAt.toISOString(),
    expiresAt: box.expiresAt.toISOString(),
  };
}

export function hasExpiredUnused(box: WaitingBoxEntity, now: Date): boolean {
  return box.codeUsedAt === null && box.expiresAt <= now;
}

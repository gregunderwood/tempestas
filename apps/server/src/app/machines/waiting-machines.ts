import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { WaitingMachineState, type WaitingMachine } from '@tempestas/domain';
import { BrokerLoginRequestService } from '../broker-logins/broker-login-request.service';
import { SystemClock } from '../common/clock';
import { describeError } from '../common/describe-error';
import { HELLO_WAIT_BEFORE_ASKING_AGAIN_MS } from '../hardware/mqtt-hardware.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { AddMachineSettings } from './add-machine-settings';
import {
  hasTakenOverNode,
  mayHaveLogin,
  type WaitingMachineEntity,
} from './models';
import { WaitingMachineStore } from './waiting-machine-store';

const SWEEP_INTERVAL_MILLISECONDS = 5_000;
const HELLO_MARGIN_MILLISECONDS = 30_000;
// Long enough for a machine whose first hello after the start is lost to answer when it is asked again.
export const HELLO_WAIT_AFTER_START_MILLISECONDS =
  HELLO_WAIT_BEFORE_ASKING_AGAIN_MS + HELLO_MARGIN_MILLISECONDS;

/** The machines added and not joined yet, and how each one leaves the list without leaving a login behind. */
@Injectable()
export class WaitingMachines {
  private readonly logger = new Logger(WaitingMachines.name);
  private readonly startedAt: Date;
  private isSweeping = false;
  private readonly machineIdsNotDiscarded = new Set<string>();

  constructor(
    private readonly store: WaitingMachineStore,
    private readonly brokerLogins: BrokerLoginRequestService,
    private readonly realtime: RealtimeGateway,
    private readonly settings: AddMachineSettings,
    private readonly clock: SystemClock,
  ) {
    this.startedAt = clock.now();
  }

  async list(): Promise<WaitingMachine[]> {
    const machines = await this.store.listWaiting(this.clock.now());
    return machines.map((machine) => this.describe(machine));
  }

  describe(machine: WaitingMachineEntity): WaitingMachine {
    return {
      id: machine.id,
      name: machine.name,
      kind: machine.kind,
      state:
        machine.codeUsedAt === null
          ? WaitingMachineState.AwaitingCommand
          : WaitingMachineState.AwaitingHello,
      replacesNode: machine.replacesNode,
      createdAt: machine.createdAt.toISOString(),
      expiresAt: this.findExpiry(machine).toISOString(),
      codeUsedAt: machine.codeUsedAt?.toISOString() ?? null,
    };
  }

  async publish(): Promise<void> {
    this.realtime.publishWaitingMachines({ machines: await this.list() });
  }

  /** Forgets a machine, with the login it may have been given and never used. */
  async discard(machine: WaitingMachineEntity): Promise<void> {
    if (await this.store.deleteUnused(machine.id)) return;
    const current = await this.store.find(machine.id);
    if (current === null) return;
    if (await this.isLoginToRemove(current)) {
      await this.removeLogin(current.name);
    }
    await this.store.delete(current.id);
  }

  async removeLogin(machineName: string): Promise<void> {
    try {
      await this.brokerLogins.removeLogin('node', machineName);
    } catch (error: unknown) {
      if (!(error instanceof ConflictException)) throw error;
      this.logger.warn(
        `No broker login removed for ${machineName}: ${describeError(error)}`,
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
      this.logger.warn(`Waiting machines not tidied: ${describeError(error)}`);
    } finally {
      this.isSweeping = false;
    }
  }

  private async discardFinished(): Promise<void> {
    let hasDiscarded = false;
    for (const machine of await this.findFinished()) {
      hasDiscarded = (await this.tryDiscard(machine)) || hasDiscarded;
    }
    if (hasDiscarded) await this.publish();
  }

  // A machine whose login cannot be removed is tried again at each sweep, so it warns once and holds up no other.
  private async tryDiscard(machine: WaitingMachineEntity): Promise<boolean> {
    try {
      await this.discard(machine);
      this.machineIdsNotDiscarded.delete(machine.id);
      return true;
    } catch (error: unknown) {
      this.warnOnce(machine, error);
      return false;
    }
  }

  private warnOnce(machine: WaitingMachineEntity, error: unknown): void {
    if (this.machineIdsNotDiscarded.has(machine.id)) return;
    this.machineIdsNotDiscarded.add(machine.id);
    this.logger.warn(
      `Machine ${machine.name} not tidied away, and will be tried again: ${describeError(error)}`,
    );
  }

  private async findFinished(): Promise<WaitingMachineEntity[]> {
    const now = this.clock.now();
    const finished: WaitingMachineEntity[] = [];
    for (const machine of await this.store.listAll()) {
      const isFinished =
        hasExpiredUnused(machine, now) ||
        this.hasNeverConnected(machine, now) ||
        (await this.hasSaidHello(machine));
      if (isFinished) finished.push(machine);
    }
    return finished;
  }

  private hasNeverConnected(machine: WaitingMachineEntity, now: Date): boolean {
    const heardSince =
      this.startedAt.getTime() + HELLO_WAIT_AFTER_START_MILLISECONDS;
    return (
      machine.loginMadeAt !== null &&
      this.findExpiry(machine) <= now &&
      heardSince <= now.getTime()
    );
  }

  private findExpiry(machine: WaitingMachineEntity): Date {
    if (machine.codeUsedAt === null) return machine.expiresAt;
    return new Date(
      machine.codeUsedAt.getTime() +
        this.settings.unusedLoginLifetimeMilliseconds,
    );
  }

  // A node still running on a login of that name keeps it, so only the record goes.
  private async isLoginToRemove(
    machine: WaitingMachineEntity,
  ): Promise<boolean> {
    if (!mayHaveLogin(machine)) return false;
    return (
      hasTakenOverNode(machine) ||
      !(await this.store.hasNodeNamed(machine.name))
    );
  }

  // A replaced node was there before its machine, so only its hello, which removes the record, says it joined.
  private async hasSaidHello(machine: WaitingMachineEntity): Promise<boolean> {
    return (
      !machine.replacesNode && (await this.store.hasNodeNamed(machine.name))
    );
  }
}

export function hasExpiredUnused(
  machine: WaitingMachineEntity,
  now: Date,
): boolean {
  return machine.codeUsedAt === null && machine.expiresAt <= now;
}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiErrorCode,
  type AddMachinePayload,
  type AddedMachine,
  type MachineKind,
  type MachineKindOffer,
  type WaitingMachine,
} from '@tempestas/domain';
import { findMachineNameProblem } from '../broker-logins/broker-login-request';
import { assertIsLeader } from '../common/assert-is-leader';
import { SystemClock } from '../common/clock';
import { HardwareService } from '../hardware/hardware.service';
import { findUnfinishedReason, listMachineKindOffers } from './machine-kinds';
import { AddMachineSettings } from './add-machine-settings';
import { generateJoinCode, hashJoinCode } from './join-code';
import { composeJoinCommand, JoinCommandSource } from './join-command-source';
import type { WaitingMachineEntity } from './models';
import { hasExpiredUnused, WaitingMachines } from './waiting-machines';
import { WaitingMachineStore } from './waiting-machine-store';

/** Adds a machine on the leader: a name, a kind and a one-time code, until the machine joins or is cancelled. */
@Injectable()
export class MachinesService {
  private readonly logger = new Logger(MachinesService.name);

  constructor(
    private readonly store: WaitingMachineStore,
    private readonly waitingMachines: WaitingMachines,
    private readonly joinCommands: JoinCommandSource,
    private readonly hardware: HardwareService,
    private readonly settings: AddMachineSettings,
    private readonly clock: SystemClock,
  ) {}

  list(): Promise<WaitingMachine[]> {
    return this.waitingMachines.list();
  }

  async listKinds(): Promise<MachineKindOffer[]> {
    return listMachineKindOffers(await this.joinCommands.find());
  }

  async add({
    name,
    kind,
    replacesNode = false,
  }: AddMachinePayload): Promise<AddedMachine> {
    assertIsLeader(this.hardware.isLeader, 'adds hardware');
    requireUsableName(name);
    requireFinishedKind(kind);
    const joinUrl = await this.requireJoinCommand();
    this.requireNotThisMachine(name);
    await this.requireNodeAsConfirmed(name, replacesNode);
    await this.discardExpired(name);

    const code = generateJoinCode();
    const machine = await this.saveWaiting({ name, kind, replacesNode }, code);
    await this.waitingMachines.publish();
    this.logger.log(
      `Machine ${name} added as ${kind}${replacesNode ? ', to replace the node of that name' : ''}; its join code works until ${machine.expiresAt.toISOString()}.`,
    );
    return {
      machine: this.waitingMachines.describe(machine),
      code,
      command: composeJoinCommand(joinUrl, code),
    };
  }

  async cancel(id: string): Promise<void> {
    assertIsLeader(this.hardware.isLeader, 'cancels what it added');
    const machine = await this.store.find(id);
    if (machine === null) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message:
          'That machine is not waiting: it joined, expired or was cancelled.',
      });
    }
    await this.waitingMachines.discard(machine);
    await this.waitingMachines.publish();
    this.logger.log(`Machine ${machine.name} cancelled before it joined.`);
  }

  private async requireJoinCommand(): Promise<string> {
    const joinCommand = await this.joinCommands.find();
    if (joinCommand.isServed) return joinCommand.url;
    throw new ServiceUnavailableException({
      code: ApiErrorCode.JoinCommandNotServed,
      message: joinCommand.reason,
    });
  }

  private requireNotThisMachine(name: string): void {
    if (name !== this.settings.ownNodeName) return;
    throw new ConflictException({
      code: ApiErrorCode.LeadersOwnMachine,
      message: `${name} is this leader itself, which cannot be replaced. Pick another name.`,
    });
  }

  private async requireNodeAsConfirmed(
    name: string,
    replacesNode: boolean,
  ): Promise<void> {
    const hasNode = await this.store.hasNodeNamed(name);
    if (hasNode && !replacesNode) {
      throw new ConflictException({
        code: ApiErrorCode.MachineNameTaken,
        message: `An agent is already named ${name}. Pick another name, or confirm that this machine replaces it.`,
      });
    }
    if (!hasNode && replacesNode) {
      throw new ConflictException({
        code: ApiErrorCode.NoNodeToReplace,
        message: `No agent is named ${name}, so there is none to replace. Add it as a new machine.`,
      });
    }
  }

  private async discardExpired(name: string): Promise<void> {
    const waiting = await this.store.findByName(name);
    if (waiting !== null && hasExpiredUnused(waiting, this.clock.now())) {
      await this.waitingMachines.discard(waiting);
    }
  }

  private async saveWaiting(
    machine: Required<AddMachinePayload>,
    code: string,
  ): Promise<WaitingMachineEntity> {
    const createdAt = this.clock.now();
    const saved = await this.store.insert({
      ...machine,
      codeHash: hashJoinCode(code),
      createdAt,
      expiresAt: new Date(
        createdAt.getTime() + this.settings.codeLifetimeMilliseconds,
      ),
    });
    if (saved !== null) return saved;
    throw new ConflictException({
      code: ApiErrorCode.MachineAlreadyWaiting,
      message: `${machine.name} is already waiting to join. Cancel it to make a new code.`,
    });
  }
}

function requireUsableName(name: string): void {
  const problem = findMachineNameProblem(name);
  if (problem === null) return;
  throw new BadRequestException({
    code: ApiErrorCode.ValidationFailed,
    message: problem,
  });
}

function requireFinishedKind(kind: MachineKind): void {
  const reason = findUnfinishedReason(kind);
  if (reason === null) return;
  throw new ConflictException({
    code: ApiErrorCode.MachineKindUnavailable,
    message: reason,
  });
}

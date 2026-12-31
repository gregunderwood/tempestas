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
  type AddBoxPayload,
  type AddedBox,
  type BoxKind,
  type BoxKindOffer,
  type WaitingBox,
} from '@tempestas/domain';
import { findBoxNameProblem } from '../broker-logins/broker-login-request';
import { assertIsLeader } from '../common/assert-is-leader';
import { SystemClock } from '../common/clock';
import { HardwareService } from '../hardware/hardware.service';
import { findUnfinishedReason, listBoxKindOffers } from './box-kinds';
import { AddBoxSettings } from './add-box-settings';
import { generateJoinCode, hashJoinCode } from './join-code';
import { composeJoinCommand, JoinCommandSource } from './join-command-source';
import type { WaitingBoxEntity } from './models';
import { hasExpiredUnused, WaitingBoxes } from './waiting-boxes';
import { WaitingBoxStore } from './waiting-box-store';

/** Adds a box on the leader: a name, a kind and a one-time code, until the box joins or is cancelled. */
@Injectable()
export class BoxesService {
  private readonly logger = new Logger(BoxesService.name);

  constructor(
    private readonly store: WaitingBoxStore,
    private readonly waitingBoxes: WaitingBoxes,
    private readonly joinCommands: JoinCommandSource,
    private readonly hardware: HardwareService,
    private readonly settings: AddBoxSettings,
    private readonly clock: SystemClock,
  ) {}

  list(): Promise<WaitingBox[]> {
    return this.waitingBoxes.list();
  }

  async listKinds(): Promise<BoxKindOffer[]> {
    return listBoxKindOffers(await this.joinCommands.find());
  }

  async add({
    name,
    kind,
    replacesNode = false,
  }: AddBoxPayload): Promise<AddedBox> {
    assertIsLeader(this.hardware.isLeader, 'adds hardware');
    requireUsableName(name);
    requireFinishedKind(kind);
    const joinUrl = await this.requireJoinCommand();
    this.requireNotThisBox(name);
    await this.requireNodeAsConfirmed(name, replacesNode);
    await this.discardExpired(name);

    const code = generateJoinCode();
    const box = await this.saveWaiting({ name, kind, replacesNode }, code);
    await this.waitingBoxes.publish();
    this.logger.log(
      `Box ${name} added as ${kind}${replacesNode ? ', to replace the node of that name' : ''}; its join code works until ${box.expiresAt.toISOString()}.`,
    );
    return {
      box: this.waitingBoxes.describe(box),
      code,
      command: composeJoinCommand(joinUrl, code),
    };
  }

  async cancel(id: string): Promise<void> {
    assertIsLeader(this.hardware.isLeader, 'cancels what it added');
    const box = await this.store.find(id);
    if (box === null) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message:
          'That machine is not waiting: it joined, expired or was cancelled.',
      });
    }
    await this.waitingBoxes.discard(box);
    await this.waitingBoxes.publish();
    this.logger.log(`Box ${box.name} cancelled before it joined.`);
  }

  private async requireJoinCommand(): Promise<string> {
    const joinCommand = await this.joinCommands.find();
    if (joinCommand.isServed) return joinCommand.url;
    throw new ServiceUnavailableException({
      code: ApiErrorCode.JoinCommandNotServed,
      message: joinCommand.reason,
    });
  }

  private requireNotThisBox(name: string): void {
    if (name !== this.settings.ownNodeName) return;
    throw new ConflictException({
      code: ApiErrorCode.LeadersOwnBox,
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
        code: ApiErrorCode.BoxNameTaken,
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
      await this.waitingBoxes.discard(waiting);
    }
  }

  private async saveWaiting(
    box: Required<AddBoxPayload>,
    code: string,
  ): Promise<WaitingBoxEntity> {
    const createdAt = this.clock.now();
    const saved = await this.store.insert({
      ...box,
      codeHash: hashJoinCode(code),
      createdAt,
      expiresAt: new Date(
        createdAt.getTime() + this.settings.codeLifetimeMilliseconds,
      ),
    });
    if (saved !== null) return saved;
    throw new ConflictException({
      code: ApiErrorCode.BoxAlreadyWaiting,
      message: `${box.name} is already waiting to join. Cancel it to make a new code.`,
    });
  }
}

function requireUsableName(name: string): void {
  const problem = findBoxNameProblem(name);
  if (problem === null) return;
  throw new BadRequestException({
    code: ApiErrorCode.ValidationFailed,
    message: problem,
  });
}

function requireFinishedKind(kind: BoxKind): void {
  const reason = findUnfinishedReason(kind);
  if (reason === null) return;
  throw new ConflictException({
    code: ApiErrorCode.BoxKindUnavailable,
    message: reason,
  });
}

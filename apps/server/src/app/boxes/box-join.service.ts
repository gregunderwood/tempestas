import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ApiErrorCode, type JoinedBox } from '@tempestas/domain';
import {
  BrokerLoginRequestService,
  UnsettledBrokerLoginException,
  type HandedOverLogin,
} from '../broker-logins/broker-login-request.service';
import { assertIsLeader } from '../common/assert-is-leader';
import { SystemClock } from '../common/clock';
import { HardwareService } from '../hardware/hardware.service';
import { AddBoxSettings } from './add-box-settings';
import { hashJoinCode } from './join-code';
import type { WaitingBoxEntity } from './models';
import { WaitingBoxes } from './waiting-boxes';
import { WaitingBoxStore } from './waiting-box-store';

/** Exchanges a one-time code for one box's broker login, which is handed over once and kept nowhere here. */
@Injectable()
export class BoxJoinService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BoxJoinService.name);

  constructor(
    private readonly store: WaitingBoxStore,
    private readonly waitingBoxes: WaitingBoxes,
    private readonly brokerLogins: BrokerLoginRequestService,
    private readonly hardware: HardwareService,
    private readonly settings: AddBoxSettings,
    private readonly clock: SystemClock,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.store.releaseInterruptedCodes();
  }

  async join(code: string): Promise<JoinedBox> {
    assertIsLeader(this.hardware.isLeader, 'takes join codes');
    const box = await this.claimCode(code);
    const { login, password } = await this.takeLoginOrRelease(box);
    await this.recordLogin(box);
    await this.waitingBoxes.publish();
    this.logger.log(`Box ${box.name} used its join code and has its login.`);
    return {
      nodeId: box.name,
      kind: box.kind,
      mqttUrl: this.settings.brokerUrl,
      nodeLogin: { username: login, password },
    };
  }

  private async claimCode(code: string): Promise<WaitingBoxEntity> {
    const box = await this.store.claimCode(
      hashJoinCode(code),
      this.clock.now(),
    );
    if (box === null) throw refuseCode();
    return box;
  }

  // Making the login cuts off whoever held it: a leftover nobody uses, or the node the owner confirmed.
  private async takeLoginOrRelease(
    box: WaitingBoxEntity,
  ): Promise<HandedOverLogin> {
    try {
      if (!box.replacesNode) await this.requireFreeName(box.name);
      return await this.brokerLogins.makeOrReplaceLogin('node', box.name);
    } catch (error: unknown) {
      await this.store.releaseCode(
        box.id,
        box.isLoginUnsettled || error instanceof UnsettledBrokerLoginException,
      );
      throw error;
    }
  }

  // A node that took the name since the box was added must not share it with a second box.
  private async requireFreeName(name: string): Promise<void> {
    if (!(await this.store.hasNodeNamed(name))) return;
    throw new ConflictException({
      code: ApiErrorCode.BoxNameTaken,
      message: `An agent is already named ${name}. Add the machine again with another name.`,
    });
  }

  private async recordLogin(box: WaitingBoxEntity): Promise<void> {
    if (await this.store.recordLogin(box.id, this.clock.now())) return;
    await this.waitingBoxes.removeLogin(box.name);
    throw refuseCode();
  }
}

// One answer for every code that does not work, so a guesser learns nothing.
function refuseCode(): ForbiddenException {
  return new ForbiddenException({
    code: ApiErrorCode.JoinCodeRefused,
    message:
      'That join code does not work: it was used, cancelled or has expired. Make a new one with Add hardware on the leader.',
  });
}

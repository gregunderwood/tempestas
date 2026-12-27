import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ApiErrorCode, type JoinedBoxLogin } from '@tempestas/domain';
import {
  BrokerLoginRequestService,
  UnsettledBrokerLoginException,
  type HandedOverLogin,
} from '../broker-logins/broker-login-request.service';
import { assertIsLeader } from '../common/assert-is-leader';
import { SystemClock } from '../common/clock';
import { HardwareService } from '../hardware/hardware.service';
import { BoxSettings } from './box-settings';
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
    private readonly settings: BoxSettings,
    private readonly clock: SystemClock,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.store.releaseInterruptedCodes();
  }

  async join(code: string): Promise<JoinedBoxLogin> {
    assertIsLeader(this.hardware.isLeader, 'takes join codes');
    const box = await this.claimCode(code);
    const { login, password } = await this.makeLoginOrRelease(box);
    await this.recordLogin(box);
    await this.waitingBoxes.publish();
    this.logger.log(`Box ${box.name} used its join code and has its login.`);
    return {
      nodeId: box.name,
      mqttUrl: this.settings.brokerUrl,
      mqttUsername: login,
      mqttPassword: password,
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

  private async makeLoginOrRelease(
    box: WaitingBoxEntity,
  ): Promise<HandedOverLogin> {
    let mayHoldLogin = box.isLoginUnsettled;
    try {
      await this.requireFreeName(box.name);
      if (mayHoldLogin) {
        await this.waitingBoxes.removeLogin(box.name);
        mayHoldLogin = false;
      }
      return await this.brokerLogins.makeLogin('node', box.name);
    } catch (error: unknown) {
      await this.store.releaseCode(
        box.id,
        mayHoldLogin || error instanceof UnsettledBrokerLoginException,
      );
      throw error;
    }
  }

  // A node that took the name since the box was added must not share it with a second box.
  private async requireFreeName(name: string): Promise<void> {
    if (!(await this.store.hasNodeNamed(name))) return;
    throw new ConflictException({
      code: ApiErrorCode.BoxNameTaken,
      message: `A node is already named ${name}. Add the box again with another name.`,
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
      'That join code does not work: it was used, cancelled or has expired. Make a new one with Add box on the leader.',
  });
}

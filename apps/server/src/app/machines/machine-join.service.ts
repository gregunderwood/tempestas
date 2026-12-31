import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ApiErrorCode, type JoinedMachine } from '@tempestas/domain';
import {
  BrokerLoginRequestService,
  UnsettledBrokerLoginException,
  type HandedOverLogin,
} from '../broker-logins/broker-login-request.service';
import { assertIsLeader } from '../common/assert-is-leader';
import { SystemClock } from '../common/clock';
import { HardwareService } from '../hardware/hardware.service';
import { AddMachineSettings } from './add-machine-settings';
import { hashJoinCode } from './join-code';
import type { WaitingMachineEntity } from './models';
import { WaitingMachines } from './waiting-machines';
import { WaitingMachineStore } from './waiting-machine-store';

/** Exchanges a one-time code for one machine's broker login, which is handed over once and kept nowhere here. */
@Injectable()
export class MachineJoinService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MachineJoinService.name);

  constructor(
    private readonly store: WaitingMachineStore,
    private readonly waitingMachines: WaitingMachines,
    private readonly brokerLogins: BrokerLoginRequestService,
    private readonly hardware: HardwareService,
    private readonly settings: AddMachineSettings,
    private readonly clock: SystemClock,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.store.releaseInterruptedCodes();
  }

  async join(code: string): Promise<JoinedMachine> {
    assertIsLeader(this.hardware.isLeader, 'takes join codes');
    const machine = await this.claimCode(code);
    const { login, password } = await this.takeLoginOrRelease(machine);
    await this.recordLogin(machine);
    await this.waitingMachines.publish();
    this.logger.log(
      `Machine ${machine.name} used its join code and has its login.`,
    );
    return {
      nodeId: machine.name,
      kind: machine.kind,
      mqttUrl: this.settings.brokerUrl,
      nodeLogin: { username: login, password },
    };
  }

  private async claimCode(code: string): Promise<WaitingMachineEntity> {
    const machine = await this.store.claimCode(
      hashJoinCode(code),
      this.clock.now(),
    );
    if (machine === null) throw refuseCode();
    return machine;
  }

  // Making the login cuts off whoever held it: a leftover nobody uses, or the node the owner confirmed.
  private async takeLoginOrRelease(
    machine: WaitingMachineEntity,
  ): Promise<HandedOverLogin> {
    try {
      if (!machine.replacesNode) await this.requireFreeName(machine.name);
      return await this.brokerLogins.makeOrReplaceLogin('node', machine.name);
    } catch (error: unknown) {
      await this.store.releaseCode(
        machine.id,
        machine.isLoginUnsettled ||
          error instanceof UnsettledBrokerLoginException,
      );
      throw error;
    }
  }

  // A node that took the name since the machine was added must not share it with a second machine.
  private async requireFreeName(name: string): Promise<void> {
    if (!(await this.store.hasNodeNamed(name))) return;
    throw new ConflictException({
      code: ApiErrorCode.MachineNameTaken,
      message: `An agent is already named ${name}. Add the machine again with another name.`,
    });
  }

  private async recordLogin(machine: WaitingMachineEntity): Promise<void> {
    if (await this.store.recordLogin(machine.id, this.clock.now())) return;
    await this.waitingMachines.removeLogin(machine.name);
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

import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiErrorCode, type WaitingMachinesChanged } from '@tempestas/domain';
import type { BrokerLoginRequestService } from '../broker-logins/broker-login-request.service';
import { FixedClock } from '../common/clock';
import type { HardwareService } from '../hardware/hardware.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import { MachineJoinService } from './machine-join.service';
import { AddMachineSettings } from './add-machine-settings';
import { MachinesService } from './machines.service';
import type {
  JoinCommandAvailability,
  JoinCommandSource,
} from './join-command-source';
import { JoinedMachines } from './joined-machines';
import { WaitingMachines } from './waiting-machines';
import type { WaitingMachineStore } from './waiting-machine-store';
import { InMemoryWaitingMachineStore } from './waiting-machine-store.fixtures';

export const ADDED_AT = new Date('2026-12-27T12:00:00Z');
export const CODE_LIFETIME_SECONDS = 15 * 60;
export const UNUSED_LOGIN_LIFETIME_SECONDS = 15 * 60;
export const MADE_PASSWORD = 'Abcdefghijklmnopqrstuvwxyz012345';
export const JOIN_URL = 'http://leader.local:8642/join';

/** The helper's part: which logins the broker holds, and how it fails when told to. */
export class FakeBrokerLogins {
  readonly held = new Set<string>();
  makeFailure: Error | null = null;
  leavesLoginWhenItFails = false;
  removeFailure: Error | null = null;
  replaceRefusal: string | null = null;
  readonly replaced: string[] = [];
  beforeMaking: () => Promise<void> = async () => undefined;

  async makeOrReplaceLogin(_kind: string, machine: string) {
    await this.beforeMaking();
    if (this.makeFailure !== null) {
      if (this.leavesLoginWhenItFails) this.held.add(machine);
      throw this.makeFailure;
    }
    if (this.replaceRefusal !== null && this.held.has(machine)) {
      throw refuse(this.replaceRefusal);
    }
    if (this.held.has(machine)) this.replaced.push(machine);
    this.held.add(machine);
    return { login: machine, password: MADE_PASSWORD };
  }

  async removeLogin(_kind: string, machine: string) {
    if (this.removeFailure !== null) throw this.removeFailure;
    if (!this.held.delete(machine)) {
      throw refuse(`${machine} has no login to remove.`);
    }
  }
}

function refuse(message: string): ConflictException {
  return new ConflictException({
    code: ApiErrorCode.BrokerLoginRefused,
    message,
  });
}

export interface MachinesBench {
  store: InMemoryWaitingMachineStore;
  brokerLogins: FakeBrokerLogins;
  clock: FixedClock;
  published: WaitingMachinesChanged[];
  hardware: { isLeader: boolean };
  joinCommand: { current: JoinCommandAvailability };
  waitingMachines: WaitingMachines;
  machines: MachinesService;
  machineJoins: MachineJoinService;
  joinedMachines: JoinedMachines;
}

type WhatOutlivesTheServer = Pick<
  MachinesBench,
  'store' | 'brokerLogins' | 'clock'
>;

/** The same database, broker and time, under a server that remembers nothing. */
export function restartServer(before: WhatOutlivesTheServer): MachinesBench {
  return makeMachinesBench(before);
}

export function makeMachinesBench(
  { store, brokerLogins, clock }: WhatOutlivesTheServer = {
    store: new InMemoryWaitingMachineStore(),
    brokerLogins: new FakeBrokerLogins(),
    clock: new FixedClock(ADDED_AT),
  },
): MachinesBench {
  const waitingMachineStore = store as unknown as WaitingMachineStore;
  const loginService = brokerLogins as unknown as BrokerLoginRequestService;
  const published: WaitingMachinesChanged[] = [];
  const realtime = {
    publishWaitingMachines: (changed: WaitingMachinesChanged) =>
      published.push(changed),
  } as unknown as RealtimeGateway;
  const hardware = { isLeader: true };
  const hardwareService = hardware as HardwareService;
  const joinCommand: MachinesBench['joinCommand'] = {
    current: { isServed: true, url: JOIN_URL },
  };
  const settings = new AddMachineSettings(
    new ConfigService({ MQTT_URL: 'mqtt://192.0.2.10:1883' }),
  );
  const waitingMachines = new WaitingMachines(
    waitingMachineStore,
    loginService,
    realtime,
    settings,
    clock,
  );
  return {
    store,
    brokerLogins,
    clock,
    published,
    hardware,
    joinCommand,
    waitingMachines,
    machines: new MachinesService(
      waitingMachineStore,
      waitingMachines,
      { find: async () => joinCommand.current } as JoinCommandSource,
      hardwareService,
      settings,
      clock,
    ),
    machineJoins: new MachineJoinService(
      waitingMachineStore,
      waitingMachines,
      loginService,
      hardwareService,
      settings,
      clock,
    ),
    joinedMachines: new JoinedMachines(waitingMachineStore, waitingMachines),
  };
}

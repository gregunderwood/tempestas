import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiErrorCode, type WaitingBoxesChanged } from '@tempestas/domain';
import type { BrokerLoginRequestService } from '../broker-logins/broker-login-request.service';
import { FixedClock } from '../common/clock';
import type { HardwareService } from '../hardware/hardware.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import { BoxJoinService } from './box-join.service';
import { AddBoxSettings } from './add-box-settings';
import { BoxesService } from './boxes.service';
import type {
  JoinCommandAvailability,
  JoinCommandSource,
} from './join-command-source';
import { JoinedBoxes } from './joined-boxes';
import { WaitingBoxes } from './waiting-boxes';
import type { WaitingBoxStore } from './waiting-box-store';
import { InMemoryWaitingBoxStore } from './waiting-box-store.fixtures';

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

  async makeOrReplaceLogin(_kind: string, box: string) {
    await this.beforeMaking();
    if (this.makeFailure !== null) {
      if (this.leavesLoginWhenItFails) this.held.add(box);
      throw this.makeFailure;
    }
    if (this.replaceRefusal !== null && this.held.has(box)) {
      throw refuse(this.replaceRefusal);
    }
    if (this.held.has(box)) this.replaced.push(box);
    this.held.add(box);
    return { login: box, password: MADE_PASSWORD };
  }

  async removeLogin(_kind: string, box: string) {
    if (this.removeFailure !== null) throw this.removeFailure;
    if (!this.held.delete(box)) {
      throw refuse(`${box} has no login to remove.`);
    }
  }
}

function refuse(message: string): ConflictException {
  return new ConflictException({
    code: ApiErrorCode.BrokerLoginRefused,
    message,
  });
}

export interface BoxesBench {
  store: InMemoryWaitingBoxStore;
  brokerLogins: FakeBrokerLogins;
  clock: FixedClock;
  published: WaitingBoxesChanged[];
  hardware: { isLeader: boolean };
  joinCommand: { current: JoinCommandAvailability };
  waitingBoxes: WaitingBoxes;
  boxes: BoxesService;
  boxJoins: BoxJoinService;
  joinedBoxes: JoinedBoxes;
}

type WhatOutlivesTheServer = Pick<
  BoxesBench,
  'store' | 'brokerLogins' | 'clock'
>;

/** The same database, broker and time, under a server that remembers nothing. */
export function restartServer(before: WhatOutlivesTheServer): BoxesBench {
  return makeBoxesBench(before);
}

export function makeBoxesBench(
  { store, brokerLogins, clock }: WhatOutlivesTheServer = {
    store: new InMemoryWaitingBoxStore(),
    brokerLogins: new FakeBrokerLogins(),
    clock: new FixedClock(ADDED_AT),
  },
): BoxesBench {
  const waitingBoxStore = store as unknown as WaitingBoxStore;
  const loginService = brokerLogins as unknown as BrokerLoginRequestService;
  const published: WaitingBoxesChanged[] = [];
  const realtime = {
    publishWaitingBoxes: (changed: WaitingBoxesChanged) =>
      published.push(changed),
  } as unknown as RealtimeGateway;
  const hardware = { isLeader: true };
  const hardwareService = hardware as HardwareService;
  const joinCommand: BoxesBench['joinCommand'] = {
    current: { isServed: true, url: JOIN_URL },
  };
  const settings = new AddBoxSettings(
    new ConfigService({ MQTT_URL: 'mqtt://192.0.2.10:1883' }),
  );
  const waitingBoxes = new WaitingBoxes(
    waitingBoxStore,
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
    waitingBoxes,
    boxes: new BoxesService(
      waitingBoxStore,
      waitingBoxes,
      { find: async () => joinCommand.current } as JoinCommandSource,
      hardwareService,
      settings,
      clock,
    ),
    boxJoins: new BoxJoinService(
      waitingBoxStore,
      waitingBoxes,
      loginService,
      hardwareService,
      settings,
      clock,
    ),
    joinedBoxes: new JoinedBoxes(waitingBoxStore, waitingBoxes),
  };
}

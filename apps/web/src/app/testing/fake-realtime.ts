import { signal } from '@angular/core';
import type {
  CalibrationsChanged,
  Device,
  EnvironmentName,
  Node,
  Reading,
  RulesCycle,
  SystemStatus,
  WaitingMachine,
  Zone,
} from '@tempestas/domain';
import {
  storeDevicePush,
  type NumberedPush,
  type PushedDevice,
} from '../core/device-pushes';
import { recordEntityPush, type PushedEntities } from '../core/entity-pushes';
import type {
  PushedCalibrations,
  PushedWaitingMachines,
  RealtimeService,
} from '../core/realtime.service';

export type FakeRealtime = Pick<
  RealtimeService,
  | 'readings'
  | 'status'
  | 'connected'
  | 'reconnectCount'
  | 'devicePushes'
  | 'recentDevicePushes'
  | 'nodePushes'
  | 'zonePushes'
  | 'latestRulesCycle'
  | 'calibrationsPush'
  | 'waitingMachinesPush'
  | 'serverClockOffsetMilliseconds'
  | 'environmentName'
  | 'isReplay'
>;

export function createFakeRealtime(
  overrides: Partial<FakeRealtime> = {},
): FakeRealtime {
  return {
    readings: signal<Record<string, Reading>>({}),
    status: signal<SystemStatus | null>(null),
    connected: signal(true),
    reconnectCount: signal(0),
    devicePushes: signal<ReadonlyMap<string, PushedDevice>>(new Map()),
    recentDevicePushes: signal<readonly NumberedPush[]>([]),
    nodePushes: signal<PushedEntities<Node>>(new Map()),
    zonePushes: signal<PushedEntities<Zone>>(new Map()),
    latestRulesCycle: signal<RulesCycle | null>(null),
    calibrationsPush: signal<PushedCalibrations | null>(null),
    waitingMachinesPush: signal<PushedWaitingMachines | null>(null),
    serverClockOffsetMilliseconds: signal(0),
    environmentName: signal<EnvironmentName | null>(null),
    isReplay: signal(false),
    ...overrides,
  };
}

export function pushDevice(realtime: FakeRealtime, device: Device): void {
  storeDevicePush(realtime, device, Date.now());
}

export function pushNode(realtime: FakeRealtime, node: Node): void {
  realtime.nodePushes.update((pushes) =>
    recordEntityPush(pushes, node, Date.now()),
  );
}

export function pushZone(realtime: FakeRealtime, zone: Zone): void {
  realtime.zonePushes.update((pushes) =>
    recordEntityPush(pushes, zone, Date.now()),
  );
}

export function pushCalibrations(
  realtime: FakeRealtime,
  changed: CalibrationsChanged,
): void {
  realtime.calibrationsPush.set({ ...changed, receivedAt: Date.now() });
}

export function pushWaitingMachines(
  realtime: FakeRealtime,
  machines: WaitingMachine[],
): void {
  realtime.waitingMachinesPush.set({ machines, receivedAt: Date.now() });
}

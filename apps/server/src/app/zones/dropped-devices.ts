import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  ApiErrorCode,
  findDroppedRoles,
  planDroppedDevice,
  type DeviceRole,
  type DroppedDevice,
  type DroppedDeviceOutcome,
  type DroppedDevicePlan,
  type HeatNotConfirmedOn,
  type HeatNotConfirmedOnDetails,
  type RuleTemplate,
} from '@tempestas/domain';
import { describeError } from '../common/describe-error';
import { DevicesService } from '../devices/devices.service';
import type { DeviceEntity } from '../devices/models';
import type { ZoneEntity } from './models';

export interface TemplateApply {
  zone: ZoneEntity;
  template: RuleTemplate;
}

export type DevicesByPlan = Readonly<Record<DroppedDevicePlan, DeviceEntity[]>>;

type Direction = 'on' | 'off';

interface SwitchResult {
  device: DeviceEntity;
  isConfirmed: boolean;
  wasSwitched: boolean;
  reason: string | null;
  canTurnOnAt: string | null;
}

const ALREADY_THERE_CODE: Record<Direction, ApiErrorCode> = {
  on: ApiErrorCode.DeviceAlreadyOn,
  off: ApiErrorCode.DeviceAlreadyOff,
};

/** Switches what a template stops driving, only ever through DevicesService and its interlocks. */
@Injectable()
export class DroppedDevices {
  private readonly logger = new Logger(DroppedDevices.name);

  constructor(private readonly devices: DevicesService) {}

  async findByPlan({ zone, template }: TemplateApply): Promise<DevicesByPlan> {
    const droppedRoles = findDroppedRoles(zone.rulesConfig, template);
    const devices =
      droppedRoles.length === 0
        ? []
        : await this.devices.findByRoles(zone.id, droppedRoles);
    const havingPlan = (plan: DroppedDevicePlan): DeviceEntity[] =>
      devices.filter(
        (device) =>
          planDroppedDevice(readRole(device), device.rulesEnabled) === plan,
      );
    return {
      'end-on': havingPlan('end-on'),
      'switch-off': havingPlan('switch-off'),
      'leave-held': havingPlan('leave-held'),
    };
  }

  /** Rejects unless every one is confirmed on, so the zone's rules must still be driving them. */
  async endHeatOn(
    heat: DeviceEntity[],
    apply: TemplateApply,
  ): Promise<DroppedDevice[]> {
    const results = await this.switchAll(heat, 'on');
    for (const result of results.filter(({ wasSwitched }) => wasSwitched)) {
      this.logOutcome(result.device, 'switched on', apply);
    }
    const unconfirmed = results.filter(({ isConfirmed }) => !isConfirmed);
    if (unconfirmed.length > 0) {
      throw this.refuseToLeaveHeatOff(unconfirmed, apply);
    }
    return results.map(({ device, wasSwitched }) =>
      toDroppedDevice(device, wasSwitched ? 'switched-on' : 'already-on'),
    );
  }

  /** Never rejects: the template is already saved, so each device not confirmed off is named instead. */
  async switchOff(
    devices: DeviceEntity[],
    apply: TemplateApply,
  ): Promise<DroppedDevice[]> {
    const results = await this.switchAll(devices, 'off');
    return results.map((result) => this.reportSwitchedOff(result, apply));
  }

  reportHeld(held: DeviceEntity[], apply: TemplateApply): DroppedDevice[] {
    return held.map((device) => {
      this.logOutcome(device, 'left as a person put it', apply);
      return toDroppedDevice(device, 'held-by-hand');
    });
  }

  // In parallel, so one dead box costs one command timeout however many devices it holds.
  private switchAll(
    devices: DeviceEntity[],
    direction: Direction,
  ): Promise<SwitchResult[]> {
    return Promise.all(
      devices.map((device) => this.switchOne(device, direction)),
    );
  }

  private async switchOne(
    device: DeviceEntity,
    direction: Direction,
  ): Promise<SwitchResult> {
    try {
      await (direction === 'on'
        ? this.devices.turnOn(device.id)
        : this.devices.turnOff(device.id));
      return buildResult(device, { isConfirmed: true, wasSwitched: true });
    } catch (error: unknown) {
      return readCode(error) === ALREADY_THERE_CODE[direction]
        ? this.confirmAlreadyThere(device, direction)
        : buildResult(device, {
            reason: describeError(error),
            canTurnOnAt: readCanTurnOnAt(error),
          });
    }
  }

  // The row says so, but only the node knows: a row can outlive a relay that failed safe since.
  private async confirmAlreadyThere(
    device: DeviceEntity,
    direction: Direction,
  ): Promise<SwitchResult> {
    try {
      const isConfirmed = await this.devices.isReportedAs(device.id, direction);
      return buildResult(
        device,
        isConfirmed
          ? { isConfirmed }
          : { reason: `Its node does not report it ${direction} now` },
      );
    } catch (error: unknown) {
      return buildResult(device, { reason: describeError(error) });
    }
  }

  private reportSwitchedOff(
    { device, isConfirmed, wasSwitched, reason }: SwitchResult,
    apply: TemplateApply,
  ): DroppedDevice {
    if (!isConfirmed) {
      this.logger.error(
        `${describeApply(apply)}: ${device.name} is NOT confirmed off, and no rule drives it now: ${reason}`,
      );
      return toDroppedDevice(device, 'not-confirmed-off', reason);
    }
    this.logOutcome(
      device,
      wasSwitched ? 'switched off' : 'already off',
      apply,
    );
    return toDroppedDevice(
      device,
      wasSwitched ? 'switched-off' : 'already-off',
    );
  }

  private refuseToLeaveHeatOff(
    unconfirmed: SwitchResult[],
    apply: TemplateApply,
  ): ConflictException {
    const devices = unconfirmed.map(toHeatNotConfirmedOn);
    const reasons = devices
      .map(({ deviceName, reason }) => `${deviceName}: ${reason}`)
      .join('; ');
    const message = `${apply.template.displayName} was not applied to ${apply.zone.displayName}, because heat it stops driving is not confirmed on. ${reasons}.`;
    this.logger.warn(message);
    const details: HeatNotConfirmedOnDetails = { devices };
    return new ConflictException({
      code: ApiErrorCode.HeatNotConfirmedOn,
      message,
      details,
    });
  }

  private logOutcome(
    device: DeviceEntity,
    outcome: string,
    apply: TemplateApply,
  ): void {
    this.logger.log(`${describeApply(apply)}: ${device.name} ${outcome}`);
  }
}

function describeApply({ zone, template }: TemplateApply): string {
  return `Template "${template.id}" on zone "${zone.slug}"`;
}

function buildResult(
  device: DeviceEntity,
  fields: Partial<Omit<SwitchResult, 'device'>>,
): SwitchResult {
  return {
    device,
    isConfirmed: false,
    wasSwitched: false,
    reason: null,
    canTurnOnAt: null,
    ...fields,
  };
}

function toDroppedDevice(
  device: DeviceEntity,
  outcome: DroppedDeviceOutcome,
  reason: string | null = null,
): DroppedDevice {
  return {
    deviceId: device.id,
    deviceName: device.name,
    role: readRole(device),
    outcome,
    reason,
  };
}

function toHeatNotConfirmedOn({
  device,
  reason,
  canTurnOnAt,
}: SwitchResult): HeatNotConfirmedOn {
  return {
    deviceId: device.id,
    deviceName: device.name,
    role: readRole(device),
    reason: reason ?? 'It is not confirmed on',
    canTurnOnAt,
  };
}

// Found by its role, so it has one.
function readRole(device: DeviceEntity): DeviceRole {
  return device.role as DeviceRole;
}

function readErrorBody(error: unknown): {
  code?: unknown;
  details?: { canTurnOnAt?: unknown };
} {
  const body = error instanceof HttpException ? error.getResponse() : null;
  return typeof body === 'object' && body !== null ? body : {};
}

function readCode(error: unknown): unknown {
  return readErrorBody(error).code;
}

function readCanTurnOnAt(error: unknown): string | null {
  const canTurnOnAt = readErrorBody(error).details?.canTurnOnAt;
  return typeof canTurnOnAt === 'string' ? canTurnOnAt : null;
}

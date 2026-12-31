import { ConflictException, Injectable, Logger } from '@nestjs/common';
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
import { readErrorCode, readErrorDetail } from '../common/api-error-body';
import { describeError } from '../common/describe-error';
import {
  DevicesService,
  type RelayDirection,
} from '../devices/devices.service';
import type { DeviceEntity } from '../devices/models';
import type { ZoneEntity } from './models';

export interface TemplateApply {
  zone: ZoneEntity;
  template: RuleTemplate;
}

export type DevicesByPlan = Readonly<Record<DroppedDevicePlan, DeviceEntity[]>>;

type SwitchStatus = 'switched' | 'already-there' | 'held' | 'not-confirmed';

interface SwitchResult {
  device: DeviceEntity;
  status: SwitchStatus;
  /** Why it is not confirmed; null for every other status. */
  reason: string | null;
  canTurnOnAt: string | null;
}

const ALREADY_THERE_CODE: Record<RelayDirection, ApiErrorCode> = {
  on: ApiErrorCode.DeviceAlreadyOn,
  off: ApiErrorCode.DeviceAlreadyOff,
};

const HEAT_OUTCOMES: Record<
  Exclude<SwitchStatus, 'not-confirmed'>,
  DroppedDeviceOutcome
> = {
  switched: 'switched-on',
  'already-there': 'already-on',
  held: 'held-by-hand',
};

const SWITCH_OFF_OUTCOMES: Record<SwitchStatus, DroppedDeviceOutcome> = {
  switched: 'switched-off',
  'already-there': 'already-off',
  held: 'held-by-hand',
  'not-confirmed': 'not-confirmed-off',
};

const LOGGED_OUTCOMES: Record<DroppedDeviceOutcome, string> = {
  'switched-off': 'switched off',
  'already-off': 'already off',
  'switched-on': 'switched on',
  'already-on': 'already on',
  'held-by-hand': 'left as a person put it',
  'not-confirmed-off': 'is NOT confirmed off',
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
    const selectByPlan = (plan: DroppedDevicePlan): DeviceEntity[] =>
      devices.filter(
        (device) =>
          planDroppedDevice(readRole(device), device.rulesEnabled) === plan,
      );
    return {
      'end-on': selectByPlan('end-on'),
      'switch-off': selectByPlan('switch-off'),
      'leave-held': selectByPlan('leave-held'),
    };
  }

  /**
   * Rejects unless every one is confirmed on, so the zone's rules must still be driving them. All are
   * checked before any is switched, or one refusal would run the others for nothing.
   */
  async endHeatOn(
    heat: DeviceEntity[],
    apply: TemplateApply,
  ): Promise<DroppedDevice[]> {
    const checks = await Promise.all(
      heat.map((device) => this.checkCanEndOn(device)),
    );
    this.refuseUnconfirmedHeat(checks, apply);

    const results = await this.switchAll(heat, 'on');
    this.refuseUnconfirmedHeat(results, apply);
    return results.map(({ device, status }) =>
      this.report(
        device,
        HEAT_OUTCOMES[status as keyof typeof HEAT_OUTCOMES],
        apply,
      ),
    );
  }

  /** Never rejects: a dead agent must not block the template, so each device not confirmed off is named instead. */
  async switchOff(
    devices: DeviceEntity[],
    apply: TemplateApply,
  ): Promise<DroppedDevice[]> {
    const results = await this.switchAll(devices, 'off');
    return results.map(({ device, status, reason }) =>
      this.report(device, SWITCH_OFF_OUTCOMES[status], apply, reason),
    );
  }

  reportHeld(held: DeviceEntity[], apply: TemplateApply): DroppedDevice[] {
    return held.map((device) => this.report(device, 'held-by-hand', apply));
  }

  private async checkCanEndOn(device: DeviceEntity): Promise<SwitchResult> {
    try {
      await this.devices.assertCanEndOn(device.id);
      return buildResult(device, 'already-there');
    } catch (error: unknown) {
      return buildNotConfirmed(device, error);
    }
  }

  // In parallel, so one dead agent costs one command timeout however many devices it holds.
  private switchAll(
    devices: DeviceEntity[],
    direction: RelayDirection,
  ): Promise<SwitchResult[]> {
    return Promise.all(
      devices.map((device) => this.switchOne(device, direction)),
    );
  }

  private async switchOne(
    device: DeviceEntity,
    direction: RelayDirection,
  ): Promise<SwitchResult> {
    try {
      const wasSwitched = await this.devices.switchUnlessHeld(
        device.id,
        direction,
      );
      return buildResult(device, wasSwitched ? 'switched' : 'held');
    } catch (error: unknown) {
      return readErrorCode(error) === ALREADY_THERE_CODE[direction]
        ? this.confirmAlreadyThere(device, direction)
        : buildNotConfirmed(device, error);
    }
  }

  // The row says so, but only the node knows: a row can outlive a relay that failed safe since.
  private async confirmAlreadyThere(
    device: DeviceEntity,
    direction: RelayDirection,
  ): Promise<SwitchResult> {
    try {
      if (await this.devices.isReportedAs(device.id, direction)) {
        return buildResult(device, 'already-there');
      }
      throw new Error(`Its agent does not report it ${direction} now`);
    } catch (error: unknown) {
      return buildNotConfirmed(device, error);
    }
  }

  private refuseUnconfirmedHeat(
    results: SwitchResult[],
    apply: TemplateApply,
  ): void {
    const devices = results
      .filter(({ status }) => status === 'not-confirmed')
      .map(toHeatNotConfirmedOn);
    if (devices.length === 0) return;

    const switchedOn = results
      .filter(({ status }) => status === 'switched')
      .map(({ device }) => device.name);
    const message = describeRefusal(devices, switchedOn, apply);
    this.logger.warn(message);
    const details: HeatNotConfirmedOnDetails = { devices, switchedOn };
    throw new ConflictException({
      code: ApiErrorCode.HeatNotConfirmedOn,
      message,
      details,
    });
  }

  private report(
    device: DeviceEntity,
    outcome: DroppedDeviceOutcome,
    apply: TemplateApply,
    reason: string | null = null,
  ): DroppedDevice {
    const line = `${describeApply(apply)}: ${device.name} ${LOGGED_OUTCOMES[outcome]}`;
    if (outcome === 'not-confirmed-off') {
      this.logger.error(`${line}: ${reason}`);
    } else {
      this.logger.log(line);
    }
    return {
      deviceId: device.id,
      deviceName: device.name,
      role: readRole(device),
      outcome,
      reason,
    };
  }
}

function describeRefusal(
  devices: HeatNotConfirmedOn[],
  switchedOn: string[],
  { zone, template }: TemplateApply,
): string {
  const reasons = devices
    .map(({ deviceName, reason }) => `${deviceName}: ${reason}`)
    .join('; ');
  const refusal = `${template.displayName} was not applied to ${zone.displayName}, because heat it stops driving is not confirmed on. ${reasons}.`;
  if (switchedOn.length === 0) return refusal;
  return `${refusal} Switched on first, and back under the zone's rules: ${switchedOn.join(', ')}.`;
}

function describeApply({ zone, template }: TemplateApply): string {
  return `Template "${template.id}" on zone "${zone.slug}"`;
}

function buildResult(
  device: DeviceEntity,
  status: Exclude<SwitchStatus, 'not-confirmed'>,
): SwitchResult {
  return { device, status, reason: null, canTurnOnAt: null };
}

function buildNotConfirmed(device: DeviceEntity, error: unknown): SwitchResult {
  return {
    device,
    status: 'not-confirmed',
    reason: describeError(error),
    canTurnOnAt: readErrorDetail(error, 'canTurnOnAt'),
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

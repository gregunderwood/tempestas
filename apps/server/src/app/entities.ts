import { WaitingMachineEntity } from './machines/models';
import {
  SensorCalibrationChangeEntity,
  SensorCalibrationEntity,
} from './calibrations/models';
import { DeviceEntity, PinTransitionEntity } from './devices/models';
import {
  NodeConfigurationEntity,
  NodeEntity,
  NodeRebootEntity,
  NodeUpdateEntity,
} from './nodes/models';
import { SensorReadingEntity } from './readings/models';
import { StaleSensorPeriodEntity } from './rules/models';
import { ZoneEntity, ZoneRuleChangeEntity } from './zones/models';

// Listed rather than globbed: a webpack bundle has no directory to scan.
export const ENTITIES = [
  ZoneEntity,
  NodeEntity,
  NodeUpdateEntity,
  NodeConfigurationEntity,
  NodeRebootEntity,
  DeviceEntity,
  PinTransitionEntity,
  SensorReadingEntity,
  StaleSensorPeriodEntity,
  SensorCalibrationEntity,
  SensorCalibrationChangeEntity,
  WaitingMachineEntity,
  ZoneRuleChangeEntity,
];

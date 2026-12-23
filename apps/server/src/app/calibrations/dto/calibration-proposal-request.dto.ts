import { Type } from 'class-transformer';
import {
  IsArray,
  IsDefined,
  IsIn,
  IsInt,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CALIBRATED_METRICS,
  CALIBRATION_WINDOW_MINUTES,
  type CalibrationProposalRequest,
  type CalibrationReference,
  type MetricKey,
} from '@tempestas/domain';
import { SensorAddressDto } from './sensor-address.dto';

// The reference is "mean" or a sensor; the service checks which, and that the sensor is in the medium.
export class CalibrationProposalRequestDto implements CalibrationProposalRequest {
  @IsIn(CALIBRATED_METRICS)
  metric!: MetricKey;

  @IsInt()
  @Min(CALIBRATION_WINDOW_MINUTES.shortest)
  @Max(CALIBRATION_WINDOW_MINUTES.longest)
  windowMinutes!: number;

  @IsDefined()
  reference!: CalibrationReference;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SensorAddressDto)
  sensors!: SensorAddressDto[];
}

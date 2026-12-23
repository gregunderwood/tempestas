import { Type } from 'class-transformer';
import { IsArray, IsIn, IsNumber, ValidateNested } from 'class-validator';
import {
  CALIBRATED_METRICS,
  type ConfirmCalibrationsRequest,
  type ConfirmedOffset,
  type MetricKey,
} from '@tempestas/domain';
import { SensorAddressDto } from './sensor-address.dto';

class ConfirmedOffsetDto extends SensorAddressDto implements ConfirmedOffset {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  offset!: number;
}

export class ConfirmCalibrationsRequestDto implements ConfirmCalibrationsRequest {
  @IsIn(CALIBRATED_METRICS)
  metric!: MetricKey;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmedOffsetDto)
  offsets!: ConfirmedOffsetDto[];
}

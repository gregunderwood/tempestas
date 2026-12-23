import { IsNumber } from 'class-validator';
import type { SetCalibrationRequest } from '@tempestas/domain';

export class SetCalibrationRequestDto implements SetCalibrationRequest {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  offset!: number;
}

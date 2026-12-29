import { IsNotEmpty, IsString } from 'class-validator';
import type { SensorAddress } from '@tempestas/domain';

export class SensorAddressDto implements SensorAddress {
  @IsString()
  @IsNotEmpty()
  nodeId!: string;

  @IsString()
  @IsNotEmpty()
  sensorId!: string;
}

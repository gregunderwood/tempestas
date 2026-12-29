import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import type {
  BoardSettings,
  GpioLevel,
  NodeConfigLine,
  NodeConfigSensor,
  NodeConfigurationRequest,
} from '@tempestas/domain';
import { GPIO_LEVELS } from '../../devices/dto/gpio-constraints';

class NodeConfigLineDto implements NodeConfigLine {
  @IsInt()
  pin!: number;

  @IsIn(GPIO_LEVELS)
  failsafe!: GpioLevel;
}

// Compared whole with what the server would send, so its shape is checked there, not field by field.
export class NodeConfigurationRequestDto implements NodeConfigurationRequest {
  @IsObject()
  sensor!: NodeConfigSensor;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => NodeConfigLineDto)
  lines!: NodeConfigLineDto[];

  @IsOptional()
  @IsInt()
  deadManS?: number | null;

  @IsOptional()
  @IsObject()
  boardSettings?: BoardSettings | null;
}

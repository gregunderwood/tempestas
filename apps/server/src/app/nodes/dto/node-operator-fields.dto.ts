import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import {
  DeviceRole,
  type BoardSettings,
  type NodeConfigSensor,
  type RolesLeftWithNoSensor,
} from '@tempestas/domain';

class RolesLeftWithNoSensorDto implements RolesLeftWithNoSensor {
  @IsUUID()
  zoneId!: string;

  @IsArray()
  @IsEnum(DeviceRole, { each: true })
  roles!: DeviceRole[];
}

// No slug (the MQTT topic segment) and no status (it moves only through admit and disable).
export abstract class NodeOperatorFieldsDto {
  @IsOptional()
  @IsUUID()
  zoneId?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => RolesLeftWithNoSensorDto)
  acknowledgedRolesLeftWithNoSensor?: RolesLeftWithNoSensorDto;

  @IsOptional()
  @IsString()
  displayName?: string;

  // `@IsOptional()` skips null as well as undefined, which is how `location: null` clears it.
  @IsOptional()
  @IsString()
  location?: string | null;

  // Checked against the agent's limits by the service; null clears it to no sensor.
  @IsOptional()
  @IsObject()
  sensorSettings?: NodeConfigSensor | null;

  // Its bounds and type are checked by the service, against the ones the agent mirrors.
  @IsOptional()
  deadManS?: number | null;

  // Checked against this node's board by the service.
  @IsOptional()
  @IsObject()
  boardSettings?: BoardSettings;
}

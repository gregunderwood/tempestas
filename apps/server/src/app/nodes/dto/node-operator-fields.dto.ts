import { IsObject, IsOptional, IsString, IsUUID } from 'class-validator';
import type { NodeConfigSensor } from '@tempestas/domain';

// No slug (the MQTT topic segment) and no status (it moves only through admit and disable).
export abstract class NodeOperatorFieldsDto {
  @IsOptional()
  @IsUUID()
  zoneId?: string;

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
}

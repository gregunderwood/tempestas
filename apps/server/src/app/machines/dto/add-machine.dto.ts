import { IsBoolean, IsEnum, IsOptional, IsString } from 'class-validator';
import { MachineKind, type AddMachinePayload } from '@tempestas/domain';

// The name's own rules are the broker-login helper's, checked by the service.
export class AddMachineDto implements AddMachinePayload {
  @IsString()
  name!: string;

  @IsEnum(MachineKind)
  kind!: MachineKind;

  @IsOptional()
  @IsBoolean()
  replacesNode?: boolean;
}

import { IsBoolean, IsEnum, IsOptional, IsString } from 'class-validator';
import { BoxKind, type AddBoxPayload } from '@tempestas/domain';

// The name's own rules are the broker-login helper's, checked by the service.
export class AddBoxDto implements AddBoxPayload {
  @IsString()
  name!: string;

  @IsEnum(BoxKind)
  kind!: BoxKind;

  @IsOptional()
  @IsBoolean()
  replacesNode?: boolean;
}

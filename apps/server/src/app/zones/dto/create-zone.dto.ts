import { IsString, Matches } from 'class-validator';
import type { CreateZonePayload } from '@tempestas/domain';

const HAS_VISIBLE_CHARACTER = /\S/;

// The slug and timezone are checked by the service, so each refusal carries its own ApiErrorCode.
export class CreateZoneDto implements CreateZonePayload {
  @IsString()
  slug!: string;

  @IsString()
  @Matches(HAS_VISIBLE_CHARACTER, { message: 'displayName must not be blank' })
  displayName!: string;

  @IsString()
  timezone!: string;
}

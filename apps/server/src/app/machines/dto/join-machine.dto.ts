import { IsString, MaxLength } from 'class-validator';
import type { JoinMachinePayload } from '@tempestas/domain';

const LONGEST_TYPED_CODE = 64;

// A code of the wrong shape is refused like any unknown one, so no answer teaches a guesser the shape.
export class JoinMachineDto implements JoinMachinePayload {
  @IsString()
  @MaxLength(LONGEST_TYPED_CODE)
  code!: string;
}

import { IsNotEmpty, IsString, ValidateIf } from 'class-validator';
import type { NodeRebootRequest } from '@tempestas/domain';

export class NodeRebootRequestDto implements NodeRebootRequest {
  // Null is an answer, for a board that names no boot; leaving it out is not.
  @ValidateIf((request: NodeRebootRequestDto) => request.hostBootId !== null)
  @IsString()
  @IsNotEmpty()
  hostBootId!: string | null;
}

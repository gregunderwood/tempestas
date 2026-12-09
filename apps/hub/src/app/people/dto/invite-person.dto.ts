import type { InvitePersonPayload } from '@tempestas/domain';
import { IsEmail } from 'class-validator';

export class InvitePersonDto implements InvitePersonPayload {
  @IsEmail()
  email!: string;
}

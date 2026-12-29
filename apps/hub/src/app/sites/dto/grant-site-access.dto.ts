import {
  type GrantSiteAccessPayload,
  HUB_SITE_ROLES,
  type HubSiteRole,
} from '@tempestas/domain';
import { IsEmail, IsIn } from 'class-validator';

export class GrantSiteAccessDto implements GrantSiteAccessPayload {
  @IsEmail()
  email!: string;

  @IsIn(HUB_SITE_ROLES)
  role!: HubSiteRole;
}

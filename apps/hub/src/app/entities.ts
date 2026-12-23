import {
  RefreshTokenEntity,
  SessionEntity,
  SignInAttemptEntity,
} from './auth/models';
import { PersonEntity } from './people/models';
import {
  SiteEntity,
  SiteGrantEntity,
  SiteGrantEventEntity,
  SiteHealthEntity,
} from './sites/models';
import { SiteTicketEntity } from './tickets/models';

export const ENTITIES = [
  PersonEntity,
  SignInAttemptEntity,
  SessionEntity,
  RefreshTokenEntity,
  SiteTicketEntity,
  SiteEntity,
  SiteGrantEntity,
  SiteGrantEventEntity,
  SiteHealthEntity,
];

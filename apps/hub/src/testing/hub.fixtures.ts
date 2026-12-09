import type {
  RefreshTokenEntity,
  SessionEntity,
  SignInAttemptEntity,
} from '../app/auth/models';
import { FixedClock } from '../app/common/clock';
import type { HubConfig } from '../app/config/hub-config';
import type { VerifiedIdentity } from '../app/identity/identity-provider';
import type { PersonEntity } from '../app/people/models';
import type { SiteTicketEntity } from '../app/tickets/models';
import { InMemoryRepository } from './in-memory-repository';

export const SIGN_IN_INSTANT = new Date('2026-12-08T18:00:00.000Z');

export function buildHubConfig(overrides: Partial<HubConfig> = {}): HubConfig {
  return {
    port: 7100,
    publicOrigin: new URL('http://localhost:4300'),
    callbackUrl: new URL('http://localhost:4300/api/auth/callback'),
    ownerEmail: 'owner@example.com',
    sessionKey: Buffer.from('a-session-key-for-specs-that-is-long-enough'),
    issuerUrl: new URL('http://127.0.0.1:7199'),
    clientId: 'hub-specs',
    clientSecret: 'hub-specs-secret',
    isInsecureIssuerAllowed: true,
    ...overrides,
  };
}

export function buildPerson(
  overrides: Partial<PersonEntity> = {},
): PersonEntity {
  return {
    id: 'person-visitor',
    email: 'visitor@example.com',
    subject: null,
    displayName: null,
    isOwner: false,
    invitedByPersonId: null,
    invitedAt: SIGN_IN_INSTANT,
    firstSignedInAt: null,
    lastSignedInAt: null,
    ...overrides,
  };
}

export function buildIdentity(
  overrides: Partial<VerifiedIdentity> = {},
): VerifiedIdentity {
  return {
    subject: 'visitor-subject',
    email: 'visitor@example.com',
    isEmailVerified: true,
    displayName: 'Vera Visitor',
    ...overrides,
  };
}

export interface HubRepositories {
  clock: FixedClock;
  people: InMemoryRepository<PersonEntity>;
  attempts: InMemoryRepository<SignInAttemptEntity>;
  sessions: InMemoryRepository<SessionEntity>;
  refreshTokens: InMemoryRepository<RefreshTokenEntity>;
  tickets: InMemoryRepository<SiteTicketEntity>;
}

/** In-memory tables with the defaults and relations the migration gives the real ones. */
export function createHubRepositories(): HubRepositories {
  const clock = new FixedClock(SIGN_IN_INSTANT);
  const people = new InMemoryRepository<PersonEntity>({
    defaults: () => ({
      subject: null,
      displayName: null,
      isOwner: false,
      invitedByPersonId: null,
      invitedAt: clock.now(),
      firstSignedInAt: null,
      lastSignedInAt: null,
    }),
  });
  const findPerson = (row: Record<string, unknown>): PersonEntity | undefined =>
    people.rows.find((person) => person.id === row['personId']);
  return {
    clock,
    people,
    attempts: new InMemoryRepository<SignInAttemptEntity>(),
    sessions: new InMemoryRepository<SessionEntity>({
      defaults: () => ({
        startedAt: clock.now(),
        lastRefreshedAt: null,
        endedAt: null,
        userAgent: null,
      }),
      relations: { person: findPerson },
    }),
    refreshTokens: new InMemoryRepository<RefreshTokenEntity>({
      defaults: () => ({ usedAt: null }),
    }),
    tickets: new InMemoryRepository<SiteTicketEntity>({
      defaults: () => ({ redeemedAt: null }),
    }),
  };
}

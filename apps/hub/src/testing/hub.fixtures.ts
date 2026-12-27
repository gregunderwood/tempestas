import type {
  RefreshTokenEntity,
  SessionEntity,
  SignInAttemptEntity,
} from '../app/auth/models';
import { AccessRevocations } from '../app/common/access-revocations';
import { FixedClock } from '../app/common/clock';
import type { HubConfig } from '../app/config/hub-config';
import type { VerifiedIdentity } from '../app/identity/identity-provider';
import type { PersonEntity } from '../app/people/models';
import {
  SiteEntity,
  SiteGrantEntity,
  SiteGrantEventEntity,
  SiteHealthEntity,
} from '../app/sites/models';
import { SiteTicketEntity } from '../app/tickets/models';
import { InMemoryRepository } from './in-memory-repository';
import { createInMemoryDataSource } from './in-memory-data-source';
import type { DataSource } from 'typeorm';

export const SIGN_IN_INSTANT = new Date('2026-12-08T18:00:00.000Z');

export function buildHubConfig(overrides: Partial<HubConfig> = {}): HubConfig {
  return {
    port: 7100,
    publicOrigin: new URL('http://localhost:4300'),
    siteOrigin: new URL('http://localhost:7100'),
    leaderPort: 7000,
    siteHealthIntervalMs: 180_000,
    siteHealthTimeoutMs: 5_000,
    callbackUrl: new URL('http://localhost:4300/api/auth/callback'),
    ownerEmail: 'owner@example.com',
    sessionKey: Buffer.from('a-session-key-for-specs-that-is-long-enough'),
    issuerUrl: new URL('http://127.0.0.1:7199'),
    clientId: 'hub-specs',
    clientSecret: 'hub-specs-secret',
    trustedProxies: 'loopback',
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
  sites: InMemoryRepository<SiteEntity>;
  grants: InMemoryRepository<SiteGrantEntity>;
  grantEvents: InMemoryRepository<SiteGrantEventEntity>;
  siteHealth: InMemoryRepository<SiteHealthEntity>;
  /** Runs a transaction's work against these same tables. */
  dataSource: DataSource;
  revocations: AccessRevocations;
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
  const findPersonIn =
    (column: string) =>
    (row: Record<string, unknown>): PersonEntity | undefined =>
      people.rows.find((person) => person.id === row[column]);
  const sites: InMemoryRepository<SiteEntity> =
    new InMemoryRepository<SiteEntity>({
      defaults: () => ({ enteredAt: clock.now() }),
      onDelete: ({ id: siteId }) =>
        Promise.all([
          grants.delete({ siteId }),
          grantEvents.delete({ siteId }),
          siteHealth.delete({ siteId }),
        ]),
    });
  const tickets = new InMemoryRepository<SiteTicketEntity>({
    defaults: () => ({ redeemedAt: null }),
  });
  const grants: InMemoryRepository<SiteGrantEntity> =
    new InMemoryRepository<SiteGrantEntity>({
      defaults: () => ({ grantedAt: clock.now(), grantedByPersonId: null }),
      relations: {
        person: findPersonIn('personId'),
        grantedBy: findPersonIn('grantedByPersonId'),
        site: (row) => sites.rows.find((site) => site.id === row['siteId']),
      },
    });
  const grantEvents = new InMemoryRepository<SiteGrantEventEntity>({
    defaults: () => ({ actedAt: clock.now(), actedByPersonId: null }),
    relations: {
      person: findPersonIn('personId'),
      actedBy: findPersonIn('actedByPersonId'),
    },
  });
  const siteHealth = new InMemoryRepository<SiteHealthEntity>({
    defaults: () => ({ reportsRelease: false }),
  });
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
      relations: { person: findPersonIn('personId') },
    }),
    refreshTokens: new InMemoryRepository<RefreshTokenEntity>({
      defaults: () => ({ usedAt: null }),
    }),
    tickets,
    sites,
    grants,
    grantEvents,
    siteHealth,
    dataSource: createInMemoryDataSource(
      new Map<unknown, InMemoryRepository<object>>([
        [SiteEntity, sites],
        [SiteGrantEntity, grants],
        [SiteGrantEventEntity, grantEvents],
        [SiteTicketEntity, tickets],
      ]),
    ),
    revocations: new AccessRevocations(),
  };
}

export function buildSite(overrides: Partial<SiteEntity> = {}): SiteEntity {
  return {
    id: 'site-taldain',
    slug: 'taldain',
    displayName: 'Taldain',
    leaderAddress: '100.64.0.50',
    enteredAt: SIGN_IN_INSTANT,
    ...overrides,
  };
}

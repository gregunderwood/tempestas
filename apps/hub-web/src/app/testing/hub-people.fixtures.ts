import type {
  HubPerson,
  HubSite,
  HubSiteAccess,
  HubSiteStatus,
} from '@tempestas/domain';

export const VERA: HubPerson = {
  id: 'person-visitor',
  email: 'visitor@example.com',
  displayName: 'Vera Visitor',
  isOwner: false,
  invitedAt: '2026-12-08T18:00:00.000Z',
  firstSignedInAt: '2026-12-08T18:05:00.000Z',
};

export const OWEN: HubPerson = {
  id: 'person-owner',
  email: 'owner@example.com',
  displayName: 'Owen Owner',
  isOwner: true,
  invitedAt: '2026-12-08T17:00:00.000Z',
  firstSignedInAt: '2026-12-08T17:05:00.000Z',
};

export const NIA: HubPerson = {
  id: 'person-newcomer',
  email: 'newcomer@example.com',
  displayName: null,
  isOwner: false,
  invitedAt: '2026-12-08T18:10:00.000Z',
  firstSignedInAt: null,
};

export const BEHIND_A_RELEASE: HubSiteStatus = {
  reach: 'reachable',
  productVersion: '0.3.0',
  hubContract: '1.1',
  availableRelease: '0.4.0',
  reportsRelease: true,
  lastSeenAt: '2026-12-23T12:00:00.000Z',
  checkedAt: '2026-12-23T12:00:00.000Z',
};

export const TALDAIN: HubSite = {
  slug: 'taldain',
  displayName: 'Taldain',
  hasViewerGrant: true,
  status: BEHIND_A_RELEASE,
};
export const ELANTRIS: HubSite = {
  slug: 'elantris',
  displayName: 'Elantris',
  hasViewerGrant: false,
  status: { ...BEHIND_A_RELEASE, availableRelease: null },
};

/** Taldain viewed by Vera, with its history; Elantris shared with nobody. */
export function buildAccess(): HubSiteAccess[] {
  return [
    {
      site: {
        slug: ELANTRIS.slug,
        displayName: ELANTRIS.displayName,
        leaderAddress: '100.64.0.51',
      },
      grants: [],
      history: [],
    },
    {
      site: {
        slug: TALDAIN.slug,
        displayName: TALDAIN.displayName,
        leaderAddress: '100.64.0.50',
      },
      grants: [
        {
          personId: VERA.id,
          personEmail: VERA.email,
          personDisplayName: VERA.displayName,
          role: 'viewer',
          grantedAt: '2026-12-08T19:00:00.000Z',
          grantedByEmail: OWEN.email,
        },
      ],
      history: [
        {
          id: 'event-1',
          action: 'granted',
          role: 'viewer',
          personEmail: VERA.email,
          actedByEmail: OWEN.email,
          actedAt: '2026-12-08T19:00:00.000Z',
        },
      ],
    },
  ];
}

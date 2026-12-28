import type { FakeLeaderHealth } from './fake-leader-answers';

export interface SeededLeader {
  slug: string;
  /** On this machine's loopback, one address per site, since every leader shares the hub's one leader port. */
  address: string;
  health: FakeLeaderHealth;
  /** Answers nothing until a walkthrough starts it. */
  startsStopped?: boolean;
}

const BEHIND_A_RELEASE: FakeLeaderHealth = {
  productVersion: '0.3.0',
  availableRelease: '0.4.0',
  reportedFields: 'hub-contract-and-release',
};

/** The leaders behind tools/seed-hub-development.sh's sites. */
export const SEEDED_LEADERS: readonly SeededLeader[] = [
  { slug: 'north-greenhouse', address: '127.0.0.1', health: BEHIND_A_RELEASE },
  { slug: 'south-greenhouse', address: '127.0.0.2', health: BEHIND_A_RELEASE },
  {
    slug: 'east-greenhouse',
    address: '127.0.0.3',
    health: {
      productVersion: '0.4.0',
      availableRelease: null,
      reportedFields: 'hub-contract-and-release',
    },
  },
  {
    slug: 'old-barn',
    address: '127.0.0.4',
    health: {
      productVersion: '0.2.0',
      availableRelease: null,
      reportedFields: 'none',
    },
  },
  {
    slug: 'far-field',
    address: '127.0.0.5',
    health: {
      productVersion: '0.4.0',
      availableRelease: null,
      reportedFields: 'hub-contract-and-release',
    },
    startsStopped: true,
  },
  {
    slug: 'west-greenhouse',
    address: '127.0.0.6',
    health: {
      productVersion: '0.4.0',
      availableRelease: null,
      reportedFields: 'hub-contract',
    },
  },
];

import type {
  HubPerson,
  HubSite,
  HubSiteStatus,
  HubSystemStatus,
  ReleaseStatus,
} from '@tempestas/domain';

const RUNNING_RELEASE = '0.5.0';
export const OFFERED_HUB_RELEASE = '0.6.0';
const LAST_CHECK_AGE_MILLISECONDS = 2 * 60_000;
const JOINED_AT = '2026-12-08T17:00:00.000Z';

export const HUB_OWNER: HubPerson = {
  id: 'person-owner',
  email: 'owner@example.com',
  displayName: 'Owen Owner',
  isOwner: true,
  invitedAt: JOINED_AT,
  firstSignedInAt: JOINED_AT,
};

export const HUB_VIEWER: HubPerson = {
  id: 'person-visitor',
  email: 'visitor@example.com',
  displayName: 'Vera Visitor',
  isOwner: false,
  invitedAt: JOINED_AT,
  firstSignedInAt: JOINED_AT,
};

function buildUpToDateSite(
  slug: string,
  displayName: string,
  now: Date,
): HubSite {
  const status: HubSiteStatus = {
    reach: 'reachable',
    productVersion: RUNNING_RELEASE,
    hubContract: '1.1',
    availableRelease: null,
    reportsRelease: true,
    lastSeenAt: now.toISOString(),
    checkedAt: now.toISOString(),
  };
  return { slug, displayName, hasViewerGrant: true, status };
}

export function buildHubSites(now: Date): HubSite[] {
  return [
    buildUpToDateSite('north-greenhouse', 'North greenhouse', now),
    buildUpToDateSite('old-barn', 'Old barn', now),
  ];
}

function buildHubRelease(now: Date): ReleaseStatus {
  return {
    runningVersion: RUNNING_RELEASE,
    available: {
      version: OFFERED_HUB_RELEASE,
      signedAt: now.toISOString(),
      notes: [
        "## What's Changed",
        '* feat(hub): the hub upgrades itself from its System page',
        '* fix(web): a removed line no longer shows its last state',
      ].join('\n'),
      packages: [{ name: 'tempestas-hub', version: OFFERED_HUB_RELEASE }],
      hubContractRange: { major: 1, oldestMinor: 1, newestMinor: 1 },
    },
    isNewerAvailable: true,
    sourceProblem: null,
    readAt: now.toISOString(),
    mirrorSync: null,
    lastUpgrade: null,
    isUpgradeRunning: false,
    pendingUpgrade: null,
    upgradeUnit: null,
    unitFirstUpgrade: null,
  };
}

export function buildHubSystemStatus(
  now: Date,
  release: Partial<ReleaseStatus> = {},
): HubSystemStatus {
  return {
    upgrader: 'nuwa',
    release: { ...buildHubRelease(now), ...release },
    blockers: [],
    siteCheck: null,
    caution: null,
  };
}

/** The offered release held up by the hub's last look at its sites, some minutes ago. */
export function buildSiteBlockedHubStatus(
  now: Date,
  blocker: string,
): HubSystemStatus {
  const checkedAt = new Date(now.getTime() - LAST_CHECK_AGE_MILLISECONDS);
  return {
    ...buildHubSystemStatus(now),
    blockers: [blocker],
    siteCheck: { checkedAt: checkedAt.toISOString() },
  };
}

// In the words of the hub's upgrade guard.
export const OLD_CONTRACT_BLOCKER =
  '0.6.0 drops hub contract 1.0, and Old barn still reports 1.0: upgrade Old barn first.';
export const SILENT_SITE_BLOCKER =
  'The hub cannot reach Far field, so it cannot tell whether 0.6.0 still serves it: bring Far field back first.';

// In the words of the hub's NuwaUpgradePath.
export const HOST_BLOCKER =
  '0.6.0 is published, but its hub images are not on the hub’s host yet, so it is not ready to install.';

// In the words nuwa's release request handler writes to its status.
export const ROLLED_BACK_REASON =
  'The release never became healthy. v0.5.0 is serving again.';

// In the words of the hub's NuwaUpgradePath.
export const TAKEN_BACK_REASON =
  'The hub’s host did not take the request, so the hub took it back and nothing changed. Check that nuwa’s release request watcher is running on it, then press Upgrade again.';

// In the words of the hub's MachineUpgradePath.
export const CONTROLLER_ON_MACHINE_CAUTION =
  'This machine also runs the controller, which the upgrade restarts with the hub. Its rules stop meanwhile, and an agent that waits longer than its dead-man puts its relays at their fail-safe levels. Relays on the controller’s own agent go to theirs while the agent restarts.';

/** A hub installed on the machine that also runs the controller, rather than on the hub's container host. */
export function buildHubOnControllerStatus(now: Date): HubSystemStatus {
  return {
    ...buildHubSystemStatus(now, {
      mirrorSync: {
        outcome: 'synced',
        message: `Serving v${OFFERED_HUB_RELEASE}: 5 packages, each checked against its signed index.`,
        attemptedAt: now.toISOString(),
        lastSyncedAt: now.toISOString(),
      },
    }),
    upgrader: 'tempestas-upgrade',
    caution: CONTROLLER_ON_MACHINE_CAUTION,
  };
}

export function buildTakenBackHubStatus(now: Date): HubSystemStatus {
  return buildHubSystemStatus(now, {
    lastUpgrade: {
      request: null,
      release: OFFERED_HUB_RELEASE,
      package: null,
      version: null,
      state: 'failed',
      reason: TAKEN_BACK_REASON,
      packages: [],
      updatedAt: now.toISOString(),
    },
  });
}

export function buildRolledBackHubStatus(now: Date): HubSystemStatus {
  return buildHubSystemStatus(now, {
    lastUpgrade: {
      request: null,
      release: OFFERED_HUB_RELEASE,
      package: null,
      version: null,
      state: 'rolled-back',
      reason: ROLLED_BACK_REASON,
      packages: [
        {
          package: 'tempestas-hub',
          previousVersion: RUNNING_RELEASE,
          version: OFFERED_HUB_RELEASE,
          installedVersion: null,
        },
      ],
      updatedAt: now.toISOString(),
    },
  });
}

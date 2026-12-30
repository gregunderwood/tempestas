import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { type FakeLeaderOptions, startFakeLeader } from './fake-leader';
import {
  type ControlledLeader,
  startControlledLeader,
  startLeaderControl,
} from './fake-leader-control';
import { SEEDED_LEADERS } from './seeded-leaders';

const DEFAULT_PORT = 7300;
const DEFAULT_HOST = '127.0.0.1';
const BUILT_DASHBOARD = 'dist/apps/web/browser';
const SEEDED_SITES = 'seeded';

function readSharedOptions(): FakeLeaderOptions {
  const dashboardDirectory = resolve(
    process.env['FAKE_LEADER_DASHBOARD'] || BUILT_DASHBOARD,
  );
  return {
    port: Number(process.env['FAKE_LEADER_PORT'] ?? DEFAULT_PORT),
    dashboardDirectory: existsSync(dashboardDirectory)
      ? dashboardDirectory
      : undefined,
  };
}

// One line per request, so whoever runs it can show that a refused request never arrived.
function logRequestsAs(label: string): FakeLeaderOptions['onRequest'] {
  return (request) =>
    console.log(
      `fake leader ${label}received ${request.method} ${request.path}${request.isUpgrade ? ' (upgrade)' : ''}`,
    );
}

async function runOneLeader(): Promise<void> {
  const leader = await startFakeLeader({
    ...readSharedOptions(),
    host: process.env['FAKE_LEADER_HOST'] ?? DEFAULT_HOST,
    onRequest: logRequestsAs(''),
  });
  console.log(`Fake leader listening on port ${leader.port}`);
}

/** One leader per seeded site, each on its own loopback address and the shared port, and the control beside them. */
async function runSeededLeaders(): Promise<void> {
  const shared = readSharedOptions();
  const leaders = new Map<string, ControlledLeader>();
  for (const seeded of SEEDED_LEADERS) {
    const options = {
      ...shared,
      host: seeded.address,
      health: seeded.health,
      onRequest: logRequestsAs(`${seeded.slug} `),
    };
    leaders.set(
      seeded.slug,
      seeded.startsStopped
        ? { options, running: null }
        : await startControlledLeader(options),
    );
  }
  console.log(
    `Fake leaders for the seeded sites listening on port ${shared.port}`,
  );
  const controlPort = process.env['FAKE_LEADER_CONTROL_PORT'];
  if (controlPort) {
    const control = await startLeaderControl(leaders, Number(controlPort));
    console.log(`Fake leader control listening on port ${control.port}`);
  }
}

void (process.env['FAKE_LEADER_SITES'] === SEEDED_SITES
  ? runSeededLeaders()
  : runOneLeader());

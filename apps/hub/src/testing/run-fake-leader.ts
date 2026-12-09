import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { startFakeLeader } from './fake-leader';

const DEFAULT_PORT = 7300;
const DEFAULT_HOST = '127.0.0.1';
const BUILT_DASHBOARD = 'dist/apps/web/browser';

async function runFakeLeader(): Promise<void> {
  const dashboardDirectory = resolve(
    process.env['FAKE_LEADER_DASHBOARD'] ?? BUILT_DASHBOARD,
  );
  const leader = await startFakeLeader({
    port: Number(process.env['FAKE_LEADER_PORT'] ?? DEFAULT_PORT),
    host: process.env['FAKE_LEADER_HOST'] ?? DEFAULT_HOST,
    dashboardDirectory: existsSync(dashboardDirectory)
      ? dashboardDirectory
      : undefined,
    // One line per request, so whoever runs it can show that a refused request never arrived.
    onRequest: (request) =>
      console.log(
        `fake leader received ${request.method} ${request.path}${request.isUpgrade ? ' (upgrade)' : ''}`,
      ),
  });
  console.log(`Fake leader listening on port ${leader.port}`);
}

void runFakeLeader();

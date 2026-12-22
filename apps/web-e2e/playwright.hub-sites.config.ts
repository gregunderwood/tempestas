import { defineConfig } from '@playwright/test';

const MILLISECONDS_PER_MINUTE = 60_000;
const ACTION_TIMEOUT_MILLISECONDS = 15_000;

// tools/hub-site-check.sh starts the hub, the fake sign-in and the fake leader with a chosen dashboard, then runs these.
export default defineConfig({
  testDir: './src/hub-sites',
  outputDir: '../../dist/.playwright/apps/web-e2e/hub-sites/test-output',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 2 * MILLISECONDS_PER_MINUTE,
  reporter: [['list']],
  expect: { timeout: ACTION_TIMEOUT_MILLISECONDS },
  use: {
    actionTimeout: ACTION_TIMEOUT_MILLISECONDS,
    channel: 'chrome',
  },
});

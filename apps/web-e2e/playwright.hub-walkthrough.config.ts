import { defineConfig } from '@playwright/test';
import {
  RECORDING_USE,
  WALKTHROUGH_TIMEOUT_MILLISECONDS,
} from 'ptah/walkthrough/settings';

const ACTION_TIMEOUT_MILLISECONDS = 15_000;

// tools/hub-e2e-stack.sh starts the fake issuer, the hub and hub-web and passes the URL hub-web answers on.
const baseURL = process.env['HUB_WALKTHROUGH_BASE_URL'];
if (!baseURL) {
  throw new Error(
    'HUB_WALKTHROUGH_BASE_URL is not set: record hub walkthroughs through tools/hub-e2e-stack.sh',
  );
}

// Walkthroughs are recordings for people, not tests, so they never retry and run one at a time.
export default defineConfig({
  testDir: './src/hub-walkthroughs',
  testMatch: '**/*.walk.ts',
  outputDir: '../../dist/.playwright/apps/web-e2e/hub-walkthroughs/test-output',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: WALKTHROUGH_TIMEOUT_MILLISECONDS,
  reporter: [['list']],
  expect: { timeout: ACTION_TIMEOUT_MILLISECONDS },
  use: {
    ...RECORDING_USE,
    baseURL,
    actionTimeout: ACTION_TIMEOUT_MILLISECONDS,
    channel: 'chrome',
  },
});

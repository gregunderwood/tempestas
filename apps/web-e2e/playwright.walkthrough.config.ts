import { defineConfig } from '@playwright/test';
import {
  RECORDING_USE,
  WALKTHROUGH_TIMEOUT_MILLISECONDS,
} from 'ptah/walkthrough/settings';

const ACTION_TIMEOUT_MILLISECONDS = 15_000;

// tools/e2e-stack.sh starts the server and web app and passes the URL they answer on.
const baseURL = process.env['E2E_STACK_BASE_URL'];

// Walkthroughs are recordings for people, not tests, so they never retry and run one at a time.
export default defineConfig({
  testDir: './src/walkthroughs',
  testMatch: '**/*.walk.ts',
  outputDir: '../../dist/.playwright/apps/web-e2e/walkthroughs/test-output',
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

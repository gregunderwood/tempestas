import { defineConfig } from '@playwright/test';
import {
  RECORDING_USE,
  WALKTHROUGH_TIMEOUT_MILLISECONDS,
} from 'ptah/walkthrough/settings';

const ACTION_TIMEOUT_MILLISECONDS = 15_000;

// The hub stack is the fake issuer, the hub and hub-web, started as docs/Infrastructure/Hub.md says.
const baseURL =
  process.env['HUB_WALKTHROUGH_BASE_URL'] ?? 'http://localhost:4300';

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

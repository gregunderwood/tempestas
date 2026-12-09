import { defineConfig } from '@playwright/test';

const MILLISECONDS_PER_MINUTE = 60_000;
// The app's 1280-pixel layout, rendered at 1.5× so the screencast is a sharp 1920 × 1080.
const VIEWPORT = { width: 1280, height: 720 };
const DEVICE_SCALE = 1.5;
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
  timeout: 10 * MILLISECONDS_PER_MINUTE,
  reporter: [['list']],
  expect: { timeout: ACTION_TIMEOUT_MILLISECONDS },
  use: {
    baseURL,
    actionTimeout: ACTION_TIMEOUT_MILLISECONDS,
    channel: 'chrome',
    viewport: VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE,
    launchOptions: {
      // Without it the screencast comes out at the viewport's size, whatever the scale factor.
      args: [`--force-device-scale-factor=${DEVICE_SCALE}`],
    },
  },
});

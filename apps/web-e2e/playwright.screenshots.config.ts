import { defineConfig } from '@playwright/test';

// The web app to shoot, the base's or the branch's, served with any API: the stubs answer every request.
const baseURL = process.env['HELD_SCREENSHOTS_BASE_URL'];

export default defineConfig({
  testDir: './src/screenshots',
  testMatch: '**/*.shoot.ts',
  outputDir: '../../dist/.playwright/apps/web-e2e/screenshots/test-output',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL,
    channel: 'chrome',
  },
});

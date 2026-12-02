import { defineConfig, type ReporterDescription } from '@playwright/test';

const MILLISECONDS_PER_MINUTE = 60_000;
const VIEWPORT = { width: 1280, height: 860 };

// tools/e2e-stack.sh starts the server and web app and passes the URL they answer on.
const baseURL = process.env['E2E_STACK_BASE_URL'];
// tools/pr-video.sh asks for a video of each test, and where to collect them.
const videosFolder = process.env['E2E_STACK_VIDEOS_FOLDER'];

function chooseReporters(): ReporterDescription[] {
  if (!videosFolder) return [['list']];
  return [
    ['list'],
    ['./src/support/test-videos-reporter.ts', { videosFolder }],
  ];
}

// The specs share one server and leave it as they found it, so they run one at a time, in order.
export default defineConfig({
  testDir: './src/stack',
  outputDir: '../../dist/.playwright/apps/web-e2e/stack/test-output',
  fullyParallel: false,
  workers: 1,
  timeout: 2 * MILLISECONDS_PER_MINUTE,
  reporter: chooseReporters(),
  use: {
    baseURL,
    channel: 'chrome',
    viewport: VIEWPORT,
    video: videosFolder ? { mode: 'on', size: VIEWPORT } : 'off',
  },
});

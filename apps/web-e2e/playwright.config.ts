import { nxE2EPreset } from '@nx/playwright/preset';
import { defineConfig } from '@playwright/test';

const WEB_URL = 'http://localhost:4200';
const WEB_SERVER_STARTS_WITHIN_MILLISECONDS = 180_000;

// The specs in src/stack need the server that tools/e2e-stack.sh starts.
export default defineConfig({
  ...nxE2EPreset(__filename, { testDir: './src/e2e' }),
  reporter: [['list']],
  use: {
    baseURL: WEB_URL,
    channel: 'chrome',
  },
  webServer: {
    command: 'npx nx run web:serve',
    url: WEB_URL,
    reuseExistingServer: true,
    timeout: WEB_SERVER_STARTS_WITHIN_MILLISECONDS,
    cwd: '../..',
  },
});

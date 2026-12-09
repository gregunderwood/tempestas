import { defineConfig } from '@playwright/test';
import { describeBoxAddressRefusals } from '@tempestas/showcase/recording-rules.mjs';
import walkthroughConfig from './playwright.walkthrough.config';

// tools/showcase/walkthrough.sh --local --box passes the box it records on; any other box is refused before a browser opens.
const boxAddress = process.env['DEMO_BOX_URL'] ?? '';
const refusals = describeBoxAddressRefusals(boxAddress);
if (refusals.length > 0) {
  throw new Error(`refusing to record: ${refusals.join(' ')}`);
}

export default defineConfig({
  ...walkthroughConfig,
  testDir: './src/demos',
  testMatch: '**/*.demo.ts',
  outputDir: '../../dist/.playwright/apps/web-e2e/demos/test-output',
  use: { ...walkthroughConfig.use, baseURL: boxAddress },
});

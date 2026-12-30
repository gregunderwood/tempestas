import { defineConfig } from '@playwright/test';
import walkthroughConfig from './playwright.walkthrough.config';

// Apart from the leader's walkthroughs, since those change the system and a follower refuses every change.
export default defineConfig({
  ...walkthroughConfig,
  testDir: './src/follower-walkthroughs',
  outputDir:
    '../../dist/.playwright/apps/web-e2e/follower-walkthroughs/test-output',
});

import { defineConfig } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  describeBoxAddressRefusal,
  prefixRefusal,
} from 'ptah/showcase/dev-box-rule.mjs';
import walkthroughConfig from './playwright.walkthrough.config';

const ADAPTER_FILE = resolve(__dirname, '../../ptah.config.json');

interface BoxLists {
  devBoxes: string[];
  productionBoxes: string[];
}

// Playwright loads this config as CommonJS and never awaits it, so the adapter is read here rather than through ptah's async loader.
function readBoxLists(): BoxLists {
  const adapter = JSON.parse(readFileSync(ADAPTER_FILE, 'utf8'));
  return {
    devBoxes: adapter.demos?.devBoxes ?? [],
    productionBoxes: adapter.terminal?.refusedHosts ?? [],
  };
}

function requireDevBox(address: string): string {
  const refusal = describeBoxAddressRefusal(address, readBoxLists());
  if (refusal) throw new Error(prefixRefusal(refusal));
  return address;
}

const boxAddress = requireDevBox(process.env['DEMO_BOX_URL'] ?? '');

export default defineConfig({
  ...walkthroughConfig,
  testDir: './src/demos',
  testMatch: '**/*.demo.ts',
  outputDir: '../../dist/.playwright/apps/web-e2e/demos/test-output',
  use: { ...walkthroughConfig.use, baseURL: boxAddress },
});

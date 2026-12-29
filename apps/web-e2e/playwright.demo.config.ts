import { defineConfig } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isLoopbackName } from 'ptah/config';
import {
  describeBoxAddressRefusal,
  prefixRefusal,
  readBoxName,
} from 'ptah/showcase/dev-box-rule.mjs';
import walkthroughConfig from './playwright.walkthrough.config';

const ADAPTER_FILE = resolve(__dirname, '../../ptah.config.json');
// Set by tools/demo-box/record-through-hub-tunnel.sh once it has checked the tunnel reaches that box's hub.
const TUNNELLED_BOX_VARIABLE = 'TEMPESTAS_DEMO_TUNNEL_BOX';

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

function refuse(refusal: string): never {
  throw new Error(prefixRefusal(refusal));
}

function isOnThisMachine(address: string): boolean {
  return isLoopbackName(readBoxName(address));
}

// localhost is a dev box only as the near end of a checked tunnel, since a tunnel could lead to any box.
function requireCheckedTunnel(boxLists: BoxLists): void {
  const tunnelledBox = process.env[TUNNELLED_BOX_VARIABLE] ?? '';
  if (!tunnelledBox) {
    refuse(
      `localhost is a dev box only through tools/demo-box/record-through-hub-tunnel.sh, which checks where the tunnel leads and sets ${TUNNELLED_BOX_VARIABLE}.`,
    );
  }
  const tunnelledAddress = `http://${tunnelledBox}`;
  if (isOnThisMachine(tunnelledAddress)) {
    refuse(
      `${TUNNELLED_BOX_VARIABLE} must name the box at the far end of the tunnel, not this machine.`,
    );
  }
  const refusal = describeBoxAddressRefusal(tunnelledAddress, boxLists);
  if (refusal) refuse(refusal);
}

function requireDevBox(address: string): string {
  const boxLists = readBoxLists();
  const refusal = describeBoxAddressRefusal(address, boxLists);
  if (refusal) refuse(refusal);
  if (isOnThisMachine(address)) requireCheckedTunnel(boxLists);
  return address;
}

const boxAddress = requireDevBox(process.env['PTAH_BOX_URL'] ?? '');

export default defineConfig({
  ...walkthroughConfig,
  testDir: './src/demos',
  testMatch: '**/*.demo.ts',
  outputDir: '../../dist/.playwright/apps/web-e2e/demos/test-output',
  use: { ...walkthroughConfig.use, baseURL: boxAddress },
});

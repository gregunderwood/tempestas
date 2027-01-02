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
// Set by tools/demo-machine/record-through-hub-tunnel.sh once it has checked the tunnel reaches that machine's hub.
const TUNNELLED_MACHINE_VARIABLE = 'TEMPESTAS_DEMO_TUNNEL_MACHINE';

interface MachineLists {
  devBoxes: string[];
  productionBoxes: string[];
}

// Playwright loads this config as CommonJS and never awaits it, so the adapter is read here rather than through ptah's async loader.
function readMachineLists(): MachineLists {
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

// localhost is a dev machine only as the near end of a checked tunnel, since a tunnel could lead to any machine.
function requireCheckedTunnel(machineLists: MachineLists): void {
  const tunnelledMachine = process.env[TUNNELLED_MACHINE_VARIABLE] ?? '';
  if (!tunnelledMachine) {
    refuse(
      `localhost is a dev machine only through tools/demo-machine/record-through-hub-tunnel.sh, which checks where the tunnel leads and sets ${TUNNELLED_MACHINE_VARIABLE}.`,
    );
  }
  const tunnelledAddress = `http://${tunnelledMachine}`;
  if (isOnThisMachine(tunnelledAddress)) {
    refuse(
      `${TUNNELLED_MACHINE_VARIABLE} must name the machine at the far end of the tunnel, not this machine.`,
    );
  }
  const refusal = describeBoxAddressRefusal(tunnelledAddress, machineLists);
  if (refusal) refuse(refusal);
}

function requireDevMachine(address: string): string {
  const machineLists = readMachineLists();
  const refusal = describeBoxAddressRefusal(address, machineLists);
  if (refusal) refuse(refusal);
  if (isOnThisMachine(address)) requireCheckedTunnel(machineLists);
  return address;
}

const machineAddress = requireDevMachine(process.env['PTAH_BOX_URL'] ?? '');

export default defineConfig({
  ...walkthroughConfig,
  testDir: './src/demos',
  testMatch: '**/*.demo.ts',
  outputDir: '../../dist/.playwright/apps/web-e2e/demos/test-output',
  use: { ...walkthroughConfig.use, baseURL: machineAddress },
});

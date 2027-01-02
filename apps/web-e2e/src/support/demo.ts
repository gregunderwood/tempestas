import { test } from '@playwright/test';
import { recordWalkthrough, type Walkthrough } from 'ptah/walkthrough';
import { readBoxName } from 'ptah/showcase/dev-box-rule.mjs';
import { TEMPESTAS_PAGE_PARTS } from './walkthrough';

// A demo sets a dev machine up as the viewer would, so it has no prepare or cleanUp, and no stack fixtures.
export type Demo = Omit<Walkthrough, 'prepare' | 'cleanUp'>;

export function demo(script: Demo): void {
  test(script.name, async ({ page, browser }) => {
    await recordWalkthrough(page, browser, script, {
      pageParts: TEMPESTAS_PAGE_PARTS,
    });
  });
}

// The machine is named by its address, so a demo never spells out a host name.
export function readDemoMachineName(address: string | undefined): string {
  if (!address)
    throw new Error('a demo needs the machine address as its baseURL');
  return readBoxName(address);
}

// tools/demo-machine/record-through-hub-tunnel.sh names the machine at the tunnel's far end once it has checked it.
export function readTunnelledMachineName(): string {
  return process.env['TEMPESTAS_DEMO_TUNNEL_MACHINE'] ?? '';
}

// The same script keeps only the hub's own session from the owner's real Google sign-in, in a private file it deletes afterwards.
export function readOwnerHubSessionFile(): string | undefined {
  return process.env['TEMPESTAS_DEMO_HUB_SESSION'] || undefined;
}

// Checked when the demo runs, not when it is listed, so a run without the script says why instead of timing out signed out.
export function requireOwnerHubSession(): void {
  test.beforeEach(() => {
    if (!readOwnerHubSessionFile()) {
      throw new Error(
        "a hub demo starts signed in, so record it through tools/demo-machine/record-through-hub-tunnel.sh, which keeps the owner's hub session for it",
      );
    }
  });
}

// Listing every demo loads this file too, so it skips rather than throws without a tunnel.
export function skipUnlessTunnelled(machineName: string): void {
  test.skip(
    machineName === '',
    'a hub demo records only through tools/demo-machine/record-through-hub-tunnel.sh',
  );
}

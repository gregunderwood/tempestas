import { test } from '@playwright/test';
import { recordWalkthrough, type Walkthrough } from 'ptah/walkthrough';
import { readBoxName } from 'ptah/showcase/dev-box-rule.mjs';
import { TEMPESTAS_PAGE_PARTS } from './walkthrough';

// A demo sets a dev box up as the viewer would, so it has no prepare or cleanUp, and no stack fixtures.
export type Demo = Omit<Walkthrough, 'prepare' | 'cleanUp'>;

export function demo(script: Demo): void {
  test(script.name, async ({ page, browser }) => {
    await recordWalkthrough(page, browser, script, {
      pageParts: TEMPESTAS_PAGE_PARTS,
    });
  });
}

// The box is named by its address, so a demo never spells out a host name.
export function readDemoBoxName(address: string | undefined): string {
  if (!address) throw new Error('a demo needs the box address as its baseURL');
  return readBoxName(address);
}

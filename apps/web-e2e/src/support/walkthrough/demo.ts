import { test } from '@playwright/test';
import { recordWalkthrough, type RecordedStory } from './walkthrough';

// A demo sets a dev box up as the viewer would, so it has no prepare or cleanUp, and no stack fixtures.
export type Demo = RecordedStory;

export function demo(script: Demo): void {
  test(script.name, async ({ page, browser }) => {
    await recordWalkthrough(page, browser, script);
  });
}

// The box is named by its address, so a demo never spells out a host name.
export function readBoxName(baseURL: string | undefined): string {
  if (!baseURL) throw new Error('a demo needs the box address as its baseURL');
  return new URL(baseURL).hostname.split('.')[0];
}

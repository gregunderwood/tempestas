import type { Browser } from '@playwright/test';
import {
  recordWalkthrough,
  type PageParts,
  type Walkthrough as PtahWalkthrough,
} from 'ptah/walkthrough';
import { findField, findOpenDialog, findOption } from './dialog';
import { test, type StackApi } from './stack';

export interface StackHands {
  stackApi: StackApi;
  browser: Browser;
  baseURL: string | undefined;
}

export interface Walkthrough extends Omit<
  PtahWalkthrough,
  'prepare' | 'cleanUp'
> {
  prepare?: (hands: StackHands) => Promise<void>;
  cleanUp?: (hands: StackHands) => Promise<void>;
}

// The app's header stays put over the top of the scrolling page.
const PAGE_HEADER_PIXELS = 80;

// Angular Material draws its dialogs and selects without the roles ptah looks for by default.
export const TEMPESTAS_PAGE_PARTS: Partial<PageParts> = {
  headerPixels: PAGE_HEADER_PIXELS,
  findOpenDialog,
  findSelect: (page, label) => findField(page, label).locator('mat-select'),
  findOption,
};

// Each walkthrough is one Playwright test, so it runs on the e2e stack with the stack specs' fixtures.
export function walkthrough(script: Walkthrough): void {
  const { prepare, cleanUp, ...story } = script;

  test.describe(script.title, () => {
    test.beforeAll(({ stackApi, browser }, { project }) =>
      prepare?.({ stackApi, browser, baseURL: project.use.baseURL }),
    );

    test.afterAll(({ stackApi, browser }, { project }) =>
      cleanUp?.({ stackApi, browser, baseURL: project.use.baseURL }),
    );

    test(script.name, async ({ page, browser }) => {
      await recordWalkthrough(page, browser, story, {
        pageParts: TEMPESTAS_PAGE_PARTS,
      });
    });
  });
}

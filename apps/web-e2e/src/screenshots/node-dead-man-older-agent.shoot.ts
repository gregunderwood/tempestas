import { expect, test, type Page } from '@playwright/test';
import type { Node } from '@tempestas/domain';
import { NODE_SLUG, buildNodeOnOlderAgent } from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const FOLDER = 'dist/showcase/older-node-says-what-it-does';
const SAVED_BEFORE_ROLLBACK_S = 600;

interface OlderNodeState {
  chosenDeadManS: number | null;
  shows: string;
}

const STATES: Readonly<Record<string, OlderNodeState>> = {
  'none-chosen': {
    chosenDeadManS: null,
    shows: 'this agent is too old to take another time. Update the agent',
  },
  'saved-before-rollback': {
    chosenDeadManS: SAVED_BEFORE_ROLLBACK_S,
    shows: 'The 10 min saved here is not used.',
  },
};

async function openNodePage(page: Page, node: Node): Promise<void> {
  await stubApi(page, [node]);
  await installFakeRealtimeServer(page, []);
  await page.goto(`/nodes/${NODE_SLUG}`);
}

for (const [stateName, state] of Object.entries(STATES)) {
  for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
    test.describe(`${stateName}, ${formFactorName}`, () => {
      test.use(formFactor);

      test('node page', async ({ page }) => {
        await openNodePage(page, buildNodeOnOlderAgent(state.chosenDeadManS));

        const holdTime = page.locator('.hold-time');
        await expect(holdTime).toContainText(state.shows);
        await expect(holdTime).toContainText('as it is for 30 s');
        await expect(holdTime.locator('button')).toHaveCount(0);
        await shootFullPage(
          page,
          readScreenshotsFolder(FOLDER),
          `${stateName}-${formFactorName}`,
        );
      });
    });
  }
}

import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS, type Node } from '@tempestas/domain';
import { buildSystemStatus } from '../fixtures/greenhouse';
import {
  BOARD_NODE_SLUG,
  HELPER_REFUSAL,
  buildNodeNeedingReboot,
  buildNodeWhoseHelperRefused,
} from '../fixtures/simulated-pi-board';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { findBoardCard } from '../support/simulated-pi';
import { stubApi } from '../support/stub-api';

interface NodeBoardState {
  buildNode: (now: Date) => Node;
  arrange: (page: Page) => Promise<void>;
  shows: string;
}

// SCREENSHOTS_STATE picks one state, so each lands in the folder of its own plan item.
const STATES: Readonly<Record<string, NodeBoardState>> = {
  'reboot-needed-warning': {
    buildNode: buildNodeNeedingReboot,
    arrange: openRebootConfirmation,
    shows: 'Heater (BCM 5): its boot level is not in place yet',
  },
  'helper-refused-on-page': {
    buildNode: buildNodeWhoseHelperRefused,
    arrange: async () => undefined,
    shows: HELPER_REFUSAL,
  },
};

const CHOSEN_STATE = process.env['SCREENSHOTS_STATE'];

async function openRebootConfirmation(page: Page): Promise<void> {
  await findBoardCard(page)
    .getByRole('button', { name: 'Reboot', exact: true })
    .click();
}

async function openNodePage(page: Page, state: NodeBoardState): Promise<void> {
  const node = state.buildNode(new Date());
  await stubApi(page);
  await page.route('/api/nodes', (route) => route.fulfill({ json: [node] }));
  await page.route(`/api/nodes/${node.id}/configurations`, (route) =>
    route.fulfill({ json: [node.configuration.lastSend] }),
  );
  await page.route('/api/calibrations', (route) => route.fulfill({ json: [] }));
  await installFakeRealtimeServer(page, [
    {
      event: REALTIME_EVENTS.systemStatus,
      payload: { ...buildSystemStatus(new Date()), quietSensors: [] },
    },
  ]);
  await page.goto(`/nodes/${BOARD_NODE_SLUG}`);
  await state.arrange(page);
  await expect(findBoardCard(page)).toContainText(state.shows);
  // The click scrolled the page, which would leave the fixed header across the middle of the shot.
  await page.evaluate(() => scrollTo(0, 0));
}

for (const [stateName, state] of Object.entries(STATES)) {
  if (CHOSEN_STATE && CHOSEN_STATE !== stateName) continue;
  for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
    test.describe(`${stateName}, ${formFactorName}`, () => {
      test.use(formFactor);

      test('node', async ({ page }) => {
        await openNodePage(page, state);
        await shootFullPage(
          page,
          readScreenshotsFolder(`dist/showcase/${stateName}`),
          `nodes-sim-pi-${formFactorName}`,
        );
      });
    });
  }
}

import { expect, test, type Page } from '@playwright/test';
import { REALTIME_EVENTS } from '@tempestas/domain';
import {
  NODE_SLUG,
  ZONE_DISPLAY_NAME,
  buildFollowerStatus,
  buildIdleDevice,
  buildNode,
  buildPendingNode,
  buildReading,
  buildRunningDevice,
} from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi } from '../support/stub-api';

const SCREENSHOTS_FOLDER = readScreenshotsFolder(
  'dist/showcase/follower-pages',
);

interface FollowerPage {
  shotName: string;
  path: string;
  shows: string;
}

const FOLLOWER_PAGES: readonly FollowerPage[] = [
  {
    shotName: 'devices',
    path: '/devices',
    shows: buildRunningDevice().name,
  },
  {
    shotName: 'nodes',
    path: '/nodes',
    shows: buildPendingNode().displayName,
  },
  {
    shotName: `nodes-${NODE_SLUG}`,
    path: `/nodes/${NODE_SLUG}`,
    shows: `In ${ZONE_DISPLAY_NAME}`,
  },
  { shotName: 'zones', path: '/zones', shows: ZONE_DISPLAY_NAME },
];

async function openFollowerPage(
  page: Page,
  { path, shows }: FollowerPage,
): Promise<void> {
  const now = new Date();
  await stubApi(page, [
    ['/api/nodes', [buildNode(), buildPendingNode()]],
    ['/api/devices', [buildRunningDevice(), buildIdleDevice()]],
    ['/api/calibrations', []],
  ]);
  await installFakeRealtimeServer(page, [
    { event: REALTIME_EVENTS.systemStatus, payload: buildFollowerStatus(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildReading(now) },
  ]);
  await page.goto(path);
  await expect(page.locator('main')).toContainText(shows);
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`a follower's pages, ${formFactorName}`, () => {
    test.use(formFactor);

    for (const followerPage of FOLLOWER_PAGES) {
      test(followerPage.shotName, async ({ page }) => {
        await openFollowerPage(page, followerPage);
        await shootFullPage(
          page,
          SCREENSHOTS_FOLDER,
          `${followerPage.shotName}-${formFactorName}`,
        );
      });
    }
  });
}

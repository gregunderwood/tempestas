import { expect, test, type Page } from '@playwright/test';
import type { Device, Node, Zone } from '@tempestas/domain';
import {
  buildAppliedWithBurnerNotConfirmedOff,
  buildGreenhouseDrivingItsBurner,
  buildHeatNotConfirmedOnRefusal,
  buildPumphouseDrivingItsHeater,
  buildRestingHeater,
  buildRunningBurner,
  FROST_PROTECTION,
  GREENHOUSE_CO2,
} from '../fixtures/dropped-devices';
import {
  buildNode,
  buildReading,
  buildSystemStatus,
} from '../fixtures/greenhouse';
import { installFakeRealtimeServer } from '../support/fake-realtime-server';
import {
  FORM_FACTORS,
  readScreenshotsFolder,
  shootFullPage,
} from '../support/screenshots';
import { stubApi, type StubOptions } from '../support/stub-api';
import {
  findApplyTemplateButton,
  findDevicesWithNoRule,
  findDialogButton,
  findDroppedDevicesOutcome,
  findHeatNotConfirmed,
  findTemplateChoice,
} from '../support/zone-templates';
import { REALTIME_EVENTS } from '@tempestas/domain';

const SCREENSHOTS_FOLDER = readScreenshotsFolder(
  'dist/showcase/dropped-devices',
);
const CREATED_STATUS_CODE = 201;
const CONFLICT_STATUS_CODE = 409;

interface ZoneToShoot {
  zone: Zone;
  device: Device;
  applyTemplateAnswer?: StubOptions['applyTemplateAnswer'];
}

async function openZones(
  page: Page,
  node: Node,
  { zone, device, applyTemplateAnswer }: ZoneToShoot,
): Promise<void> {
  await stubApi(page, [node], {
    responses: new Map<string, unknown>([
      ['/api/zones', [zone]],
      ['/api/devices', [device]],
      ['/api/zones/templates', [FROST_PROTECTION, GREENHOUSE_CO2]],
    ]),
    applyTemplateAnswer,
  });
  const now = new Date();
  await installFakeRealtimeServer(page, [
    { event: REALTIME_EVENTS.systemStatus, payload: buildSystemStatus(now) },
    { event: REALTIME_EVENTS.readingLatest, payload: buildReading(now) },
  ]);
  await page.goto('/zones');
}

async function applyTemplate(
  page: Page,
  zoneToShoot: ZoneToShoot,
  templateName: string,
): Promise<void> {
  await openZones(page, buildNode(), zoneToShoot);
  await findApplyTemplateButton(zoneToShoot.zone.displayName)(page).click();
  await findTemplateChoice(templateName)(page).click();
  await findDialogButton(`Apply ${templateName}`)(page).click();
}

for (const [formFactorName, formFactor] of Object.entries(FORM_FACTORS)) {
  test.describe(`a template on ${formFactorName}`, () => {
    test.use(formFactor);

    test('unconfirmed-device-named', async ({ page }) => {
      const now = new Date();
      await applyTemplate(
        page,
        {
          zone: buildGreenhouseDrivingItsBurner(),
          device: buildRunningBurner(now),
          applyTemplateAnswer: {
            status: CREATED_STATUS_CODE,
            json: buildAppliedWithBurnerNotConfirmedOff(now),
          },
        },
        FROST_PROTECTION.displayName,
      );
      await expect(findDroppedDevicesOutcome(page)).toContainText(
        'NOT confirmed off',
      );
      await shootFullPage(
        page,
        SCREENSHOTS_FOLDER,
        `unconfirmed-device-named-${formFactorName}`,
      );
    });

    test('unconfirmed-device-kept-on-card', async ({ page }) => {
      const now = new Date();
      const { zone } = buildAppliedWithBurnerNotConfirmedOff(now);
      await openZones(
        page,
        { ...buildNode(), online: false },
        { zone, device: buildRunningBurner(now) },
      );
      const devicesWithNoRule = findDevicesWithNoRule(zone.displayName)(page);
      await devicesWithNoRule.scrollIntoViewIfNeeded();
      await expect(devicesWithNoRule).toContainText('not known to be off');
      await shootFullPage(
        page,
        SCREENSHOTS_FOLDER,
        `unconfirmed-device-kept-on-card-${formFactorName}`,
      );
    });

    test('heat-not-confirmed-refused', async ({ page }) => {
      const now = new Date();
      await applyTemplate(
        page,
        {
          zone: buildPumphouseDrivingItsHeater(),
          device: buildRestingHeater(now),
          applyTemplateAnswer: {
            status: CONFLICT_STATUS_CODE,
            json: buildHeatNotConfirmedOnRefusal(now),
          },
        },
        GREENHOUSE_CO2.displayName,
      );
      await findHeatNotConfirmed(page).scrollIntoViewIfNeeded();
      await expect(findHeatNotConfirmed(page)).toContainText('Not applied.');
      await shootFullPage(
        page,
        SCREENSHOTS_FOLDER,
        `heat-not-confirmed-refused-${formFactorName}`,
      );
    });
  });
}

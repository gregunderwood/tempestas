import type { Locator, Page } from '@playwright/test';
import { findNavLink } from '../support/app.po';
import { delayFirstReportAnswers } from '../support/held-report-requests';
import {
  findPlaceholderCards,
  findReportCards,
  findReportTab,
  REPORT_TAB_PAGES,
  type ReportTabPage,
} from '../support/report-tabs';
import {
  addDeviceOnEveryRelayPin,
  removeDevicesNamedFrom,
} from '../stack/test-devices';
import {
  caption,
  click,
  emphasis,
  scene,
  waitFor,
  type Scene,
  type Target,
} from 'ptah/walkthrough';
import { walkthrough } from '../support/walkthrough';

const DEVICE_NAME_PREFIX = 'Walkthrough';
// The app gives up on a request after 15 seconds and shows a failure instead of blank cards.
const FIRST_ANSWER_DELAY_MILLISECONDS = 14_000;
const FIRST_ANSWER_DELAY_SECONDS = FIRST_ANSWER_DELAY_MILLISECONDS / 1000;
const [RUNTIME, FREEZE_MARGIN, TIME_IN_RANGE, NODE_HEALTH, CO2_ENRICHMENT] =
  REPORT_TAB_PAGES;

// Words every first card of each report carries, whatever the stack's zones are called.
const FIRST_CARD_WORDS = new Map<ReportTabPage, string>([
  [RUNTIME, 'Hours on'],
  [FREEZE_MARGIN, "Nights are the zone's dark hours"],
  [TIME_IN_RANGE, "Days and nights are the zone's daylight window"],
  [NODE_HEALTH, 'Stale sensors'],
  [CO2_ENRICHMENT, "Days are the zone's daylight window"],
]);

function placeholders(page: Page): Locator {
  return page
    .locator('temp-pinboard')
    .filter({ has: findPlaceholderCards(page) });
}

function firstCard(page: Page): Locator {
  return findReportCards(page).first();
}

function cardColumns(page: Page): Locator {
  return page.locator('temp-report-section temp-pinboard');
}

function tab(report: ReportTabPage): Target {
  return (page) => findReportTab(page, report);
}

function waitForCards(report: ReportTabPage): ReturnType<typeof waitFor> {
  return waitFor(firstCard, FIRST_CARD_WORDS.get(report) ?? '', {
    timelapse: true,
  });
}

function firstLoadOf(
  report: ReportTabPage,
  opener: Target,
  loadingCaption: string,
  packedCaption: string,
): Scene {
  return scene(
    `${report.tabLabel}, loading for the first time`,
    `Each report's first answer is held back ${FIRST_ANSWER_DELAY_SECONDS} seconds here, so its loading can be seen.`,
    [
      click(opener, { navigates: true }),
      caption(loadingCaption),
      emphasis(placeholders),
      waitForCards(report),
      caption(packedCaption),
      emphasis(cardColumns),
    ],
  );
}

walkthrough({
  name: 'report-tabs',
  title: 'Moving through the reports',
  startAt: '/dashboard',
  prepare: async ({ stackApi }) => {
    await removeDevicesNamedFrom(stackApi, DEVICE_NAME_PREFIX);
    await addDeviceOnEveryRelayPin(stackApi, DEVICE_NAME_PREFIX);
  },
  cleanUp: ({ stackApi }) =>
    removeDevicesNamedFrom(stackApi, DEVICE_NAME_PREFIX),
  preparePage: (page) =>
    delayFirstReportAnswers(page, FIRST_ANSWER_DELAY_MILLISECONDS),
  scenes: [
    firstLoadOf(
      RUNTIME,
      (page) => findNavLink(page, 'Reports'),
      'While Runtime loads, a spinner turns and blank cards hold the places of its cards.',
      'The cards take those places, each only as tall as its content, packed into columns.',
    ),
    firstLoadOf(
      FREEZE_MARGIN,
      tab(FREEZE_MARGIN),
      'Freeze margin has not loaded yet, so it opens on blank cards too.',
      'Its wide cards arrive without moving the page around.',
    ),
    firstLoadOf(
      TIME_IN_RANGE,
      tab(TIME_IN_RANGE),
      'Time in range opens on its blank cards.',
      'Then its zones, one card each.',
    ),
    firstLoadOf(
      NODE_HEALTH,
      tab(NODE_HEALTH),
      'Agent health opens on blank cards.',
      'Short and tall cards pack together, with no gap under the short ones.',
    ),
    firstLoadOf(
      CO2_ENRICHMENT,
      tab(CO2_ENRICHMENT),
      'CO₂ enrichment opens on blank cards.',
      'And its card arrives in their place.',
    ),
    scene(
      'Back to Runtime',
      'Only the first answer was held back, so this one comes at once.',
      [
        click(tab(RUNTIME), { navigates: true }),
        waitForCards(RUNTIME),
        caption(
          'Back on Runtime, a fresh fetch answers at once and the packed cards are back.',
        ),
        emphasis(cardColumns),
      ],
    ),
  ],
});

import { writeFileSync } from 'node:fs';
import type { Page, TestInfo, WebSocket } from '@playwright/test';
import { REALTIME_EVENTS, type SystemStatus } from '@tempestas/domain';
import { expect, test } from '../support/stack';
import {
  offerRelease,
  putBackOldUpgradeUnit,
} from '../support/stand-in-release';

// Runs against tools/e2e-stack.sh: the server runs 0.4.0 under the stand-in upgrade unit, which restarts it onto
// 0.5.0, and then, with v0.4.0's unit put back, onto 0.6.0 through the unit step.
const NEXT_RELEASE = '0.5.0';
const LATER_RELEASE = '0.6.0';
const UNIT_STEP = 'Upgrading the upgrade unit first';
const OLD_UNIT_REFUSAL = 'Only a tempestas package can be upgraded.';
const UPGRADE = `Upgrade to ${NEXT_RELEASE}`;
const INSTALLING = `Installing ${NEXT_RELEASE}`;
const INSTALLED = `Installed ${NEXT_RELEASE}, was 0.4.0`;
const SOCKET_IO_EVENT_PREFIX = '42';
const SOCKET_PATH = '/socket.io/';
const API_PATH = '/api/';
const UPGRADE_REQUEST = 'POST /api/system/upgrade';
const STATUS_PATHS = ['/api/health', '/api/system'];
const TIMELINE_FILE = 'system-upgrade-timeline.json';
// Installing, a restart and the first status after it; the stand-in takes about twenty seconds in all.
const OUTCOME_WITHIN_MILLISECONDS = 90_000;
// The source is read every five minutes unless a Sync now waits, as it does not when an earlier spec left one.
const OFFER_WITHIN_MILLISECONDS = 6 * 60_000;

interface TimelineEntry {
  secondsSincePressed: number;
  event: string;
  detail: string;
}

function readSocketEvent(payload: string | Buffer): [string, unknown] | null {
  const text = payload.toString();
  if (!text.startsWith(SOCKET_IO_EVENT_PREFIX)) {
    return null;
  }
  const [event, body] = JSON.parse(text.slice(SOCKET_IO_EVENT_PREFIX.length));
  return [event, body];
}

function describeRelease(status: SystemStatus): string {
  const release = status.release;
  if (!release) return 'no release status yet';
  const lastUpgrade = release.lastUpgrade;
  const pending = release.pendingUpgrade
    ? `, request ${release.pendingUpgrade.request} waits`
    : '';
  const unitFirst = release.unitFirstUpgrade;
  const asked = unitFirst?.isReleaseRequested
    ? `, request ${unitFirst.request} asked for`
    : '';
  const outcome = lastUpgrade
    ? `, last upgrade ${lastUpgrade.request} ${lastUpgrade.state}`
    : '';
  return `runs ${release.runningVersion}${pending}${asked}${outcome}`;
}

/** Every socket open and close, every system status, and every API request, from the press on. */
function recordTimeline(page: Page): {
  timeline: TimelineEntry[];
  markPressed(): void;
} {
  const timeline: TimelineEntry[] = [];
  let pressedAt: number | null = null;
  const record = (event: string, detail: string): void => {
    if (pressedAt === null) return;
    timeline.push({
      secondsSincePressed: (Date.now() - pressedAt) / 1000,
      event,
      detail,
    });
  };
  page.on('websocket', (socket: WebSocket) => {
    if (!socket.url().includes(SOCKET_PATH)) return;
    record('socket open', socket.url());
    socket.on('close', () => record('socket closed', socket.url()));
    socket.on('framereceived', ({ payload }) => {
      const socketEvent = readSocketEvent(payload);
      if (socketEvent?.[0] !== REALTIME_EVENTS.systemStatus) return;
      record(
        REALTIME_EVENTS.systemStatus,
        describeRelease(socketEvent[1] as SystemStatus),
      );
    });
  });
  page.on('load', () => record('page load', page.url()));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith(API_PATH)) return;
    record('api request', `${request.method()} ${url.pathname}`);
  });
  return { timeline, markPressed: () => (pressedAt = Date.now()) };
}

// A refetch of devices on reconnecting is not polling; asking the server how the upgrade goes would be.
function isStatusRequest(entry: TimelineEntry): boolean {
  return (
    entry.event === 'api request' &&
    entry.detail !== UPGRADE_REQUEST &&
    STATUS_PATHS.some((path) => entry.detail.includes(path))
  );
}

async function attachTimeline(
  timeline: TimelineEntry[],
  testInfo: TestInfo,
): Promise<void> {
  const timelineFile = testInfo.outputPath(TIMELINE_FILE);
  writeFileSync(timelineFile, JSON.stringify(timeline, null, 2));
  await testInfo.attach(TIMELINE_FILE, {
    path: timelineFile,
    contentType: 'application/json',
  });
}

function upgradeButton(page: Page, label = UPGRADE) {
  return page
    .locator('.release-card button')
    .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
}

test('the System page follows an upgrade through the server restart to its outcome', async ({
  page,
  stackApi,
}, testInfo) => {
  test.setTimeout(OFFER_WITHIN_MILLISECONDS + 2 * OUTCOME_WITHIN_MILLISECONDS);
  await offerRelease(stackApi, NEXT_RELEASE);
  const { timeline, markPressed } = recordTimeline(page);

  await page.goto('/system');
  await expect(upgradeButton(page)).toBeVisible({
    timeout: OFFER_WITHIN_MILLISECONDS,
  });
  await upgradeButton(page).click();
  await expect(page.getByRole('note').first()).toContainText('fail-safe');
  markPressed();
  const accepted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/system/upgrade',
  );
  await upgradeButton(page).click();
  const { request } = (await (await accepted).json()) as { request: string };

  await expect(page.getByRole('status')).toContainText(INSTALLING, {
    timeout: OUTCOME_WITHIN_MILLISECONDS,
  });
  await expect(page.getByRole('status')).toContainText(INSTALLED, {
    timeout: OUTCOME_WITHIN_MILLISECONDS,
  });
  await attachTimeline(timeline, testInfo);
  expect(
    timeline.filter((entry) => entry.event === 'page load'),
    'the page follows the upgrade without reloading',
  ).toEqual([]);
  const installingFrame = timeline.findIndex(
    (entry) =>
      entry.event === REALTIME_EVENTS.systemStatus &&
      entry.detail.includes(`last upgrade ${request} installing`),
  );
  const socketClosed = timeline.findIndex(
    (entry) => entry.event === 'socket closed',
  );
  expect(installingFrame, 'an installing frame for this request').not.toBe(-1);
  expect(socketClosed, 'the socket closes for the restart').toBeGreaterThan(
    installingFrame,
  );
  expect(
    timeline.findIndex((entry) => entry.event === 'socket open'),
    'the socket opens again after the restart',
  ).toBeGreaterThan(socketClosed);
  expect(
    timeline.filter((entry) => isStatusRequest(entry)),
    'the page reads the upgrade from the socket alone after the press',
  ).toEqual([]);
  const health = await stackApi.get<{ release: { runningVersion: string } }>(
    '/api/health',
  );
  expect(health.release.runningVersion).toBe(NEXT_RELEASE);
});

test('on a machine whose upgrade unit predates release requests, the page upgrades the unit first, then the release', async ({
  page,
  stackApi,
}, testInfo) => {
  test.setTimeout(OFFER_WITHIN_MILLISECONDS + 3 * OUTCOME_WITHIN_MILLISECONDS);
  const upgrade = `Upgrade to ${LATER_RELEASE}`;
  await putBackOldUpgradeUnit();
  await offerRelease(stackApi, LATER_RELEASE);
  const { timeline, markPressed } = recordTimeline(page);

  await page.goto('/system');
  await expect(upgradeButton(page, upgrade)).toBeVisible({
    timeout: OFFER_WITHIN_MILLISECONDS,
  });
  await expect(page.locator('.unit-first')).toBeVisible({
    timeout: OUTCOME_WITHIN_MILLISECONDS,
  });
  await upgradeButton(page, upgrade).click();
  markPressed();
  const accepted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/system/upgrade',
  );
  await upgradeButton(page, upgrade).click();
  const { request, unitRequest } = (await (await accepted).json()) as {
    request: string;
    unitRequest: string;
  };

  expect(unitRequest).toBe(`${request}-unit`);
  await expect(page.getByRole('status')).toContainText(UNIT_STEP);
  await expect(page.getByRole('status')).toContainText(
    `Installed ${LATER_RELEASE}, was ${NEXT_RELEASE}`,
    { timeout: 2 * OUTCOME_WITHIN_MILLISECONDS },
  );
  await attachTimeline(timeline, testInfo);
  expect(
    timeline.filter((entry) => entry.event === 'page load'),
    'the page follows both steps without reloading',
  ).toEqual([]);
  const unitInstalled = timeline.findIndex((entry) =>
    entry.detail.includes(`last upgrade ${unitRequest} installed`),
  );
  // The stand-in unit can take the release request within one read, so it may first show as taken.
  const releaseRequested = timeline.findIndex((entry) =>
    [
      `request ${request} waits`,
      `request ${request} asked for`,
      `last upgrade ${request} `,
    ].some((named) => entry.detail.includes(named)),
  );
  expect(unitInstalled, 'the unit step installs').not.toBe(-1);
  // One frame can carry both, as the server leaves the request in the same tick that it reads the unit installed.
  expect(
    releaseRequested,
    'the server never shows the release request before the unit step installs',
  ).toBeGreaterThanOrEqual(unitInstalled);
  await expect(page.locator('temp-system-page')).not.toContainText(
    OLD_UNIT_REFUSAL,
  );
  const health = await stackApi.get<{
    release: { runningVersion: string; upgradeUnit: { version: string } };
  }>('/api/health');
  expect(health.release.runningVersion).toBe(LATER_RELEASE);
  expect(health.release.upgradeUnit.version).toBe(LATER_RELEASE);
});

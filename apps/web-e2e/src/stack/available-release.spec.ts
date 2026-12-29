import { writeFileSync } from 'node:fs';
import type { Page, WebSocket } from '@playwright/test';
import { REALTIME_EVENTS, type SystemStatus } from '@tempestas/domain';
import { expect, test } from '../support/stack';

// Runs against tools/e2e-stack.sh, whose stand-in apt source serves 0.4.0 and moves to 0.5.0 when asked.
const RUNNING_RELEASE = '0.4.0';
const NEXT_RELEASE = '0.5.0';
const RELEASE_SOURCE_URL = process.env['E2E_STACK_RELEASE_SOURCE_URL'];
const NEXT_RELEASE_PATH = '/stand-in/next-release';
const SOCKET_IO_EVENT_PREFIX = '42';
const TIMELINE_FILE = 'system-status-timeline.json';
// The server reads every 5 s while a Sync now waits; a few reads' margin.
const RELEASE_ARRIVES_WITHIN_MILLISECONDS = 30_000;

interface TimelineEntry {
  secondsSinceOpened: number;
  event: string;
  availableRelease: string | null;
  mirrorSyncedAt: string | null;
}

function readSocketEvent(payload: string | Buffer): [string, unknown] | null {
  const text = payload.toString();
  if (!text.startsWith(SOCKET_IO_EVENT_PREFIX)) {
    return null;
  }
  const [event, body] = JSON.parse(text.slice(SOCKET_IO_EVENT_PREFIX.length));
  return [event, body];
}

function recordSystemStatuses(page: Page, openedAt: number): TimelineEntry[] {
  const timeline: TimelineEntry[] = [];
  page.on('websocket', (socket: WebSocket) => {
    socket.on('framereceived', ({ payload }) => {
      const socketEvent = readSocketEvent(payload);
      if (socketEvent?.[0] !== REALTIME_EVENTS.systemStatus) {
        return;
      }
      const status = socketEvent[1] as SystemStatus;
      timeline.push({
        secondsSinceOpened: (Date.now() - openedAt) / 1000,
        event: REALTIME_EVENTS.systemStatus,
        availableRelease: status.release?.available?.version ?? null,
        mirrorSyncedAt: status.release?.mirrorSync?.lastSyncedAt ?? null,
      });
    });
  });
  return timeline;
}

function findNewestRelease(timeline: TimelineEntry[]): string | null {
  return timeline.at(-1)?.availableRelease ?? null;
}

test('a release the source starts serving reaches the open dashboard over the socket', async ({
  page,
  stackApi,
}, testInfo) => {
  expect(
    RELEASE_SOURCE_URL,
    'tools/e2e-stack.sh passes the stand-in source',
  ).toBeTruthy();
  const openedAt = Date.now();
  const timeline = recordSystemStatuses(page, openedAt);
  let pageLoads = 0;
  page.on('load', () => (pageLoads += 1));

  await page.goto('/');
  await expect.poll(() => findNewestRelease(timeline)).toBe(RUNNING_RELEASE);

  const syncNow = await stackApi.postIgnoringStatus('/api/system/sync-now');
  expect(syncNow.status()).toBe(202);
  await fetch(`${RELEASE_SOURCE_URL}${NEXT_RELEASE_PATH}`, { method: 'POST' });

  await expect
    .poll(() => findNewestRelease(timeline), {
      timeout: RELEASE_ARRIVES_WITHIN_MILLISECONDS,
    })
    .toBe(NEXT_RELEASE);
  expect(pageLoads).toBe(1);

  const timelineFile = testInfo.outputPath(TIMELINE_FILE);
  writeFileSync(timelineFile, JSON.stringify(timeline, null, 2));
  await testInfo.attach(TIMELINE_FILE, {
    path: timelineFile,
    contentType: 'application/json',
  });
});

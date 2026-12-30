import type { Page, Route } from '@playwright/test';
import type { Node } from '@tempestas/domain';
import {
  buildBoxKindOffers,
  buildEmptyDayNightStats,
  buildEmptyZoneHistory,
  buildNode,
  buildZone,
} from '../fixtures/greenhouse';

const API_URLS = '/api/**';
const UNSTUBBED_STATUS_CODE = 501;

function buildResponsesByPath(nodes: Node[]): ReadonlyMap<string, unknown> {
  return new Map<string, unknown>([
    ['/api/nodes', nodes],
    ...nodes.map((node): [string, unknown] => [
      `/api/nodes/${node.id}/configurations`,
      [],
    ]),
    ['/api/devices', []],
    ['/api/boxes', []],
    ['/api/boxes/kinds', buildBoxKindOffers()],
    ['/api/calibrations', []],
    ['/api/zones', [buildZone()]],
    ['/api/zone-history', buildEmptyZoneHistory()],
    ['/api/readings/latest', []],
    ['/api/readings', []],
    ['/api/readings/stats/day-night', buildEmptyDayNightStats()],
    ['/api/rules/latest-cycle', { cycle: null }],
  ]);
}

// Readings come only over the socket, so a card on the dashboard proves the socket stub delivered.
export async function stubApi(
  page: Page,
  nodes: Node[] = [buildNode()],
  ownResponses: readonly (readonly [string, unknown])[] = [],
): Promise<void> {
  const responsesByPath = new Map([
    ...buildResponsesByPath(nodes),
    ...ownResponses,
  ]);
  await page.route(API_URLS, (route) => answer(route, responsesByPath));
}

async function answer(
  route: Route,
  responsesByPath: ReadonlyMap<string, unknown>,
): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const isStubbed = request.method() === 'GET' && responsesByPath.has(path);
  if (!isStubbed) {
    await route.fulfill({
      status: UNSTUBBED_STATUS_CODE,
      json: { message: 'Not stubbed in the smoke test' },
    });
    return;
  }
  await route.fulfill({ json: responsesByPath.get(path) });
}

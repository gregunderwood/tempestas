import type { Page, Route } from '@playwright/test';
import { ApiErrorCode, type Node } from '@tempestas/domain';
import {
  buildMachineKindOffers,
  buildEmptyDayNightStats,
  buildEmptyZoneHistory,
  buildNode,
  buildZone,
} from '../fixtures/greenhouse';

const API_URLS = '/api/**';
const UNSTUBBED_STATUS_CODE = 501;
const CONFLICT_STATUS_CODE = 409;
const RULE_CHANGES_PATH = /^\/api\/zones\/[^/]+\/rule-changes$/;
const APPLY_TEMPLATE_PATH = /^\/api\/zones\/[^/]+\/template$/;

export interface StubOptions {
  /** A follower refuses every change to policy, as the real server does. */
  isFollower?: boolean;
  /** Answers by path, in place of the stub's own. */
  ownResponses?: readonly (readonly [string, unknown])[];
  /** What the server answers when any template is applied to any zone. */
  applyTemplateAnswer?: { status: number; json: unknown };
}

function buildResponsesByPath(nodes: Node[]): ReadonlyMap<string, unknown> {
  return new Map<string, unknown>([
    ['/api/nodes', nodes],
    ...nodes.map((node): [string, unknown] => [
      `/api/nodes/${node.id}/configurations`,
      [],
    ]),
    ['/api/devices', []],
    ['/api/machines', []],
    ['/api/machines/kinds', buildMachineKindOffers()],
    ['/api/calibrations', []],
    ['/api/zones', [buildZone()]],
    ['/api/zone-history', buildEmptyZoneHistory()],
    ['/api/readings/latest', []],
    ['/api/readings', []],
    ['/api/readings/stats/day-night', buildEmptyDayNightStats()],
    ['/api/rules/latest-cycle', { cycle: null }],
    ['/api/zones/templates', []],
  ]);
}

// Readings come only over the socket, so a card on the dashboard proves the socket stub delivered.
export async function stubApi(
  page: Page,
  nodes: Node[] = [buildNode()],
  options: StubOptions = {},
): Promise<void> {
  const responsesByPath = new Map([
    ...buildResponsesByPath(nodes),
    ...(options.ownResponses ?? []),
  ]);
  await page.route(API_URLS, (route) =>
    answer(route, responsesByPath, options),
  );
}

async function answer(
  route: Route,
  responsesByPath: ReadonlyMap<string, unknown>,
  options: StubOptions,
): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const isGet = request.method() === 'GET';
  if (isGet && RULE_CHANGES_PATH.test(path)) {
    await route.fulfill({ json: [] });
    return;
  }
  if (options.isFollower && APPLY_TEMPLATE_PATH.test(path)) {
    await refuseAsFollower(route);
    return;
  }
  if (options.applyTemplateAnswer && APPLY_TEMPLATE_PATH.test(path)) {
    await route.fulfill(options.applyTemplateAnswer);
    return;
  }
  const isStubbed = isGet && responsesByPath.has(path);
  if (!isStubbed) {
    await route.fulfill({
      status: UNSTUBBED_STATUS_CODE,
      json: { message: 'Not stubbed in the smoke test' },
    });
    return;
  }
  await route.fulfill({ json: responsesByPath.get(path) });
}

async function refuseAsFollower(route: Route): Promise<void> {
  await route.fulfill({
    status: CONFLICT_STATUS_CODE,
    json: {
      code: ApiErrorCode.ControllerIsFollower,
      message:
        'This server is a follower; only the leader applies rule templates.',
    },
  });
}

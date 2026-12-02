import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  extractApiRoutes,
  extractPagePaths,
  findUnknownRoutes,
  readKnownRoutes,
} from './known-routes.mjs';

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));

const CONTROLLER_SOURCE = `
@Controller('nodes')
export class NodesController {
  @Get()
  findAll() {}

  @Get(':id')
  findOne() {}

  @Post(':id/configuration')
  @HttpCode(202)
  sendConfiguration() {}
}
`;

const KNOWN_ROUTES = {
  pages: ['dashboard', 'nodes/:slug', 'reports/runtime'],
  apiRoutes: [
    { method: 'GET', path: '/api/nodes' },
    { method: 'POST', path: '/api/nodes/:id/configuration' },
  ],
};

function buildPlanWith(evidence) {
  return { evidence };
}

function buildScreenshots(pages) {
  return { id: 'pages', kind: 'screenshots', details: { pages } };
}

function buildApiExamples(requests) {
  return { id: 'api', kind: 'api-examples', details: { requests } };
}

describe('extractPagePaths', () => {
  it('reads each literal route path, leaving out the empty and catch-all ones', () => {
    const routesSource = `[{ path: '', redirectTo: 'dashboard' }, { path: 'nodes/:slug' }, { path: '**' }]`;
    assert.deepEqual(extractPagePaths(routesSource), ['nodes/:slug']);
  });
});

describe('extractApiRoutes', () => {
  it('joins the controller prefix and each handler path under /api', () => {
    assert.deepEqual(extractApiRoutes(CONTROLLER_SOURCE), [
      { method: 'GET', path: '/api/nodes' },
      { method: 'GET', path: '/api/nodes/:id' },
      { method: 'POST', path: '/api/nodes/:id/configuration' },
    ]);
  });

  it('finds nothing in a file with no controller', () => {
    assert.deepEqual(extractApiRoutes('export class NodesService {}'), []);
  });
});

describe('findUnknownRoutes', () => {
  it('accepts a concrete page path that a route with a parameter matches', () => {
    const plan = buildPlanWith([
      buildScreenshots(['nodes/sim-pi', 'reports/runtime']),
    ]);
    assert.deepEqual(findUnknownRoutes(plan, KNOWN_ROUTES), []);
  });

  it('checks both sides of a page that moved', () => {
    const plan = buildPlanWith([
      buildScreenshots(['reports=reports/new-report']),
    ]);
    assert.deepEqual(findUnknownRoutes(plan, KNOWN_ROUTES), [
      'pages: no web route matches page "reports"',
      'pages: no web route matches page "reports/new-report"',
    ]);
  });

  it('accepts a request whose placeholder stands for a parameter', () => {
    const plan = buildPlanWith([
      buildApiExamples([
        { method: 'POST', path: '/api/nodes/{sim-pi}/configuration' },
        { method: 'GET', path: '/api/nodes?status=pending' },
      ]),
    ]);
    assert.deepEqual(findUnknownRoutes(plan, KNOWN_ROUTES), []);
  });

  it('names a request no controller handles, including the wrong method', () => {
    const plan = buildPlanWith([
      buildApiExamples([
        { method: 'DELETE', path: '/api/nodes/{sim-pi}/configuration' },
        { method: 'GET', path: '/api/plans' },
      ]),
    ]);
    assert.deepEqual(findUnknownRoutes(plan, KNOWN_ROUTES), [
      'api: no controller handles DELETE /api/nodes/{sim-pi}/configuration',
      'api: no controller handles GET /api/plans',
    ]);
  });
});

describe('readKnownRoutes', () => {
  it("reads this checkout's pages, report tabs and controllers", () => {
    const knownRoutes = readKnownRoutes(REPOSITORY_ROOT);
    assert.ok(knownRoutes.pages.includes('nodes/:slug'));
    assert.ok(knownRoutes.pages.includes('reports/runtime'));
    assert.ok(
      knownRoutes.apiRoutes.some(
        (route) =>
          route.method === 'POST' &&
          route.path === '/api/nodes/:id/configuration',
      ),
    );
  });
});

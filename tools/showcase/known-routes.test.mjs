import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  extractApiRoutes,
  extractPagePaths,
  extractStringConstants,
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
    { method: 'GET', path: '/api/agent-releases/:app/:version/files/*path' },
  ],
  unreadableControllers: [],
};

const CONSTANT_CONTROLLER_SOURCE = `
@Controller(AGENT_RELEASES_ROUTE)
export class AgentReleasesController {
  @Get()
  list() {}

  @Get(\`:app/:version/\${MANIFEST_FILE}\`)
  readManifest() {}
}
`;

const ROUTE_CONSTANTS = {
  AGENT_RELEASES_ROUTE: 'agent-releases',
  MANIFEST_FILE: 'manifest.json',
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

  it('resolves a controller path and a handler template built from constants', () => {
    assert.deepEqual(
      extractApiRoutes(CONSTANT_CONTROLLER_SOURCE, ROUTE_CONSTANTS),
      [
        { method: 'GET', path: '/api/agent-releases' },
        {
          method: 'GET',
          path: '/api/agent-releases/:app/:version/manifest.json',
        },
      ],
    );
  });

  it('says it cannot read a controller whose constant it cannot resolve', () => {
    assert.equal(extractApiRoutes(CONSTANT_CONTROLLER_SOURCE, {}), null);
  });

  it('says it cannot read a file with no controller', () => {
    assert.equal(extractApiRoutes('export class NodesService {}'), null);
  });
});

describe('extractStringConstants', () => {
  it('reads each upper-case string constant', () => {
    const source = `export const AGENT_RELEASES_ROUTE = 'agent-releases';\nconst limit = 'x';`;
    assert.deepEqual(extractStringConstants(source), {
      AGENT_RELEASES_ROUTE: 'agent-releases',
    });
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

  it('matches a wildcard route against any rest of the path', () => {
    const plan = buildPlanWith([
      buildApiExamples([
        {
          method: 'GET',
          path: '/api/agent-releases/agent-linux/1.4.0/files/bin/agent',
        },
      ]),
    ]);
    assert.deepEqual(findUnknownRoutes(plan, KNOWN_ROUTES), []);
  });

  it('warns about every controller it could not read', () => {
    const knownRoutes = {
      ...KNOWN_ROUTES,
      unreadableControllers: [
        'apps/server/src/app/greenhouse/greenhouse.controller.ts',
      ],
    };
    assert.deepEqual(findUnknownRoutes(buildPlanWith([]), knownRoutes), [
      'could not read the routes in apps/server/src/app/greenhouse/greenhouse.controller.ts, so they are not checked',
    ]);
  });

  it('lets a looked-up value stand only where the route has a parameter', () => {
    const plan = buildPlanWith([
      buildApiExamples([
        { method: 'GET', path: '/api/{anything}' },
        { method: 'POST', path: '/api/{a}/{b}/{c}' },
      ]),
    ]);
    assert.equal(findUnknownRoutes(plan, KNOWN_ROUTES).length, 2);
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

  it('reads at least one route from every controller in the checkout', () => {
    const knownRoutes = readKnownRoutes(REPOSITORY_ROOT);
    assert.deepEqual(knownRoutes.unreadableControllers, []);
    assert.ok(knownRoutes.controllers.length > 0);
    for (const controller of knownRoutes.controllers) {
      assert.ok(
        controller.routes.length > 0,
        `${controller.file} yields no route`,
      );
    }
    assert.ok(
      knownRoutes.apiRoutes.some(
        (route) =>
          route.method === 'GET' && route.path === '/api/agent-releases',
      ),
    );
  });
});

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const WEB_ROUTES_FILE = 'apps/web/src/app/app.routes.ts';
const REPORT_TABS_FILE = 'apps/web/src/app/features/reports/report-tabs.ts';
const REPORTS_PAGE = 'reports';
const SERVER_APP_DIR = 'apps/server/src/app';
const CONTROLLER_FILE_SUFFIX = '.controller.ts';
const API_PREFIX = '/api';

const ROUTE_PATH_LITERAL = /\bpath:\s*'([^']*)'/g;
const CATCH_ALL_PAGE = '**';
const CONTROLLER_DECORATOR = /@Controller\(\s*'([^']*)'\s*\)/;
const HANDLER_DECORATOR =
  /@(Get|Post|Put|Patch|Delete)\(\s*(?:'([^']*)')?\s*\)/g;
const PLACEHOLDER_SEGMENT = /^(:[\w-]+|\{[^}]+\})$/;

export function readKnownRoutes(repositoryRoot) {
  const readSource = (relativePath) =>
    readFileSync(join(repositoryRoot, relativePath), 'utf8');
  return {
    pages: [
      ...extractPagePaths(readSource(WEB_ROUTES_FILE)),
      ...extractPagePaths(readSource(REPORT_TABS_FILE)).map(
        (tabPath) => `${REPORTS_PAGE}/${tabPath}`,
      ),
    ],
    apiRoutes: listControllerFiles(
      join(repositoryRoot, SERVER_APP_DIR),
    ).flatMap((controllerFile) =>
      extractApiRoutes(readFileSync(controllerFile, 'utf8')),
    ),
  };
}

export function extractPagePaths(routesSource) {
  return [...routesSource.matchAll(ROUTE_PATH_LITERAL)]
    .map((match) => match[1])
    .filter((pagePath) => pagePath !== '' && pagePath !== CATCH_ALL_PAGE);
}

export function extractApiRoutes(controllerSource) {
  const controller = CONTROLLER_DECORATOR.exec(controllerSource);
  if (!controller) return [];
  return [...controllerSource.matchAll(HANDLER_DECORATOR)].map((handler) => ({
    method: handler[1].toUpperCase(),
    path: joinPath(API_PREFIX, controller[1], handler[2] ?? ''),
  }));
}

export function findUnknownRoutes(plan, knownRoutes) {
  return plan.evidence.flatMap((item) => {
    if (item.kind === 'screenshots') {
      return listScreenshotPages(item.details.pages)
        .filter((pagePath) => !isKnownPage(pagePath, knownRoutes.pages))
        .map(
          (pagePath) => `${item.id}: no web route matches page "${pagePath}"`,
        );
    }
    if (item.kind === 'api-examples') {
      return item.details.requests
        .filter((request) => !isKnownApiRoute(request, knownRoutes.apiRoutes))
        .map(
          (request) =>
            `${item.id}: no controller handles ${request.method} ${request.path}`,
        );
    }
    return [];
  });
}

function listControllerFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith(CONTROLLER_FILE_SUFFIX),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

function listScreenshotPages(pageArguments) {
  return pageArguments.flatMap((pageArgument) => pageArgument.split('='));
}

function isKnownPage(pagePath, knownPages) {
  return knownPages.some((knownPage) => doSegmentsMatch(pagePath, knownPage));
}

function isKnownApiRoute(request, knownApiRoutes) {
  const pathWithoutQuery = request.path.split('?')[0];
  return knownApiRoutes.some(
    (route) =>
      route.method === request.method &&
      doSegmentsMatch(pathWithoutQuery, route.path),
  );
}

function doSegmentsMatch(concretePath, routePath) {
  const concreteSegments = splitSegments(concretePath);
  const routeSegments = splitSegments(routePath);
  return (
    concreteSegments.length === routeSegments.length &&
    routeSegments.every(
      (routeSegment, position) =>
        isPlaceholder(routeSegment) ||
        isPlaceholder(concreteSegments[position]) ||
        routeSegment === concreteSegments[position],
    )
  );
}

function isPlaceholder(segment) {
  return PLACEHOLDER_SEGMENT.test(segment);
}

function splitSegments(path) {
  return path.split('/').filter((segment) => segment !== '');
}

function joinPath(...parts) {
  return '/' + parts.flatMap(splitSegments).join('/');
}

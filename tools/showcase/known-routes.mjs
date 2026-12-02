import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const WEB_ROUTES_FILE = 'apps/web/src/app/app.routes.ts';
const REPORT_TABS_FILE = 'apps/web/src/app/features/reports/report-tabs.ts';
const REPORTS_PAGE = 'reports';
const SERVER_APP_DIR = 'apps/server/src/app';
const CONTROLLER_FILE_SUFFIX = '.controller.ts';
const TYPESCRIPT_FILE_SUFFIX = '.ts';
const API_PREFIX = '/api';

const ROUTE_PATH_LITERAL = /\bpath:\s*'([^']*)'/g;
const CATCH_ALL_PAGE = '**';
const CONTROLLER_DECORATOR = /@Controller\(\s*([^)]*?)\s*\)/;
const HANDLER_DECORATOR = /@(Get|Post|Put|Patch|Delete)\(\s*([^)]*?)\s*\)/g;
const STRING_CONSTANT = /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*'([^']*)'/g;
const QUOTED_ARGUMENT = /^'([^']*)'$/;
const TEMPLATE_ARGUMENT = /^`([^`]*)`$/;
const TEMPLATE_SUBSTITUTION = /\$\{\s*([A-Z][A-Z0-9_]*)\s*\}/g;
const CONSTANT_ARGUMENT = /^[A-Z][A-Z0-9_]*$/;
const ROUTE_PARAMETER = /^:[\w-]+$/;
const ROUTE_WILDCARD = /^\*/;
const LOOKED_UP_VALUE = /^\{[^}]+\}$/;

export function readKnownRoutes(repositoryRoot) {
  const readSource = (relativePath) =>
    readFileSync(join(repositoryRoot, relativePath), 'utf8');
  const controllers = listControllerFiles(
    join(repositoryRoot, SERVER_APP_DIR),
  ).map((controllerFile) => ({
    file: relative(repositoryRoot, controllerFile),
    routes: extractApiRoutes(
      readFileSync(controllerFile, 'utf8'),
      readStringConstantsBeside(controllerFile),
    ),
  }));
  return {
    controllers,
    pages: [
      ...extractPagePaths(readSource(WEB_ROUTES_FILE)),
      ...extractPagePaths(readSource(REPORT_TABS_FILE)).map(
        (tabPath) => `${REPORTS_PAGE}/${tabPath}`,
      ),
    ],
    apiRoutes: controllers.flatMap((controller) => controller.routes ?? []),
    unreadableControllers: controllers
      .filter((controller) => controller.routes === null)
      .map((controller) => controller.file),
  };
}

export function extractPagePaths(routesSource) {
  return [...routesSource.matchAll(ROUTE_PATH_LITERAL)]
    .map((match) => match[1])
    .filter((pagePath) => pagePath !== '' && pagePath !== CATCH_ALL_PAGE);
}

/** The controller's routes, or null when a decorator's path cannot be read from the source. */
export function extractApiRoutes(controllerSource, stringConstants = {}) {
  const controller = CONTROLLER_DECORATOR.exec(controllerSource);
  if (!controller) return null;
  const controllerPath = resolveRouteArgument(controller[1], stringConstants);
  const handlers = [...controllerSource.matchAll(HANDLER_DECORATOR)].map(
    (handler) => ({
      method: handler[1].toUpperCase(),
      handlerPath: resolveRouteArgument(handler[2], stringConstants),
    }),
  );
  const isUnreadable =
    controllerPath === null ||
    handlers.some((handler) => handler.handlerPath === null);
  if (isUnreadable) return null;
  return handlers.map((handler) => ({
    method: handler.method,
    path: joinPath(API_PREFIX, controllerPath, handler.handlerPath),
  }));
}

export function extractStringConstants(source) {
  return Object.fromEntries(
    [...source.matchAll(STRING_CONSTANT)].map((match) => [match[1], match[2]]),
  );
}

export function findUnknownRoutes(plan, knownRoutes) {
  const unreadable = knownRoutes.unreadableControllers.map(
    (file) => `could not read the routes in ${file}, so they are not checked`,
  );
  const unknown = plan.evidence.flatMap((item) => {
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
  return [...unreadable, ...unknown];
}

function resolveRouteArgument(argument, stringConstants) {
  if (argument === '') return '';
  const quoted = QUOTED_ARGUMENT.exec(argument);
  if (quoted) return quoted[1];
  if (CONSTANT_ARGUMENT.test(argument))
    return stringConstants[argument] ?? null;
  const template = TEMPLATE_ARGUMENT.exec(argument);
  if (!template) return null;
  const names = [...template[1].matchAll(TEMPLATE_SUBSTITUTION)].map(
    (match) => match[1],
  );
  if (!names.every((name) => name in stringConstants)) return null;
  return template[1].replace(
    TEMPLATE_SUBSTITUTION,
    (substitution, name) => stringConstants[name],
  );
}

// A controller's route constants live in its own feature folder, so that is where they are looked up.
function readStringConstantsBeside(controllerFile) {
  const featureDir = dirname(controllerFile);
  return Object.assign(
    {},
    ...readdirSync(featureDir)
      .filter((fileName) => fileName.endsWith(TYPESCRIPT_FILE_SUFFIX))
      .map((fileName) =>
        extractStringConstants(
          readFileSync(join(featureDir, fileName), 'utf8'),
        ),
      ),
  );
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
  return knownPages.some((knownPage) =>
    doesPathMatchRoute(pagePath, knownPage),
  );
}

function isKnownApiRoute(request, knownApiRoutes) {
  const pathWithoutQuery = request.path.split('?')[0];
  return knownApiRoutes.some(
    (route) =>
      route.method === request.method &&
      doesPathMatchRoute(pathWithoutQuery, route.path),
  );
}

function doesPathMatchRoute(concretePath, routePath) {
  const concreteSegments = splitSegments(concretePath);
  const routeSegments = splitSegments(routePath);
  const wildcardPosition = routeSegments.findIndex((segment) =>
    ROUTE_WILDCARD.test(segment),
  );
  const hasWildcard = wildcardPosition !== -1;
  const isRightLength = hasWildcard
    ? concreteSegments.length > wildcardPosition
    : concreteSegments.length === routeSegments.length;
  const fixedSegments = hasWildcard
    ? routeSegments.slice(0, wildcardPosition)
    : routeSegments;
  return (
    isRightLength &&
    fixedSegments.every((routeSegment, position) =>
      doesSegmentMatch(concreteSegments[position], routeSegment),
    )
  );
}

function doesSegmentMatch(concreteSegment, routeSegment) {
  if (ROUTE_PARAMETER.test(routeSegment)) return true;
  if (LOOKED_UP_VALUE.test(concreteSegment)) return false;
  return routeSegment === concreteSegment;
}

function splitSegments(path) {
  return path.split('/').filter((segment) => segment !== '');
}

function joinPath(...parts) {
  return '/' + parts.flatMap(splitSegments).join('/');
}

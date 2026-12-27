import {
  Controller,
  Get,
  type INestApplication,
  Post,
  type Provider,
  RequestMethod,
  type Type,
} from '@nestjs/common';
import {
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { APP_GUARD, MetadataScanner } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import { ApiErrorCode } from '@tempestas/domain';
import { AppModule } from './app.module';
import { FollowedLeader } from './common/followed-leader';
import { ChangesOnlyThisBox } from './common/leader-only.guard';
import { HardwareService } from './hardware/hardware.service';

// Adding one here lets a follower do it: only for a request that changes nothing but the box it is sent to.
const CHANGE_ONLY_THIS_BOX = ['POST /system/sync-now', 'POST /system/upgrade'];

const LOOKING_METHODS: ReadonlySet<RequestMethod> = new Set([
  RequestMethod.GET,
  RequestMethod.HEAD,
  RequestMethod.OPTIONS,
]);
const PATH_PARAMETER = /[:*]\w+/g;
const ANY_PARAMETER = 'any';

interface Route {
  method: string;
  path: string;
}

interface ModuleParts {
  imports?: unknown[];
  controllers?: Type[];
}

interface DynamicModuleLike extends ModuleParts {
  module: Type;
}

interface ForwardReferenceLike {
  forwardRef: () => unknown;
}

function listControllers(
  importedModule: unknown,
  seenModules = new Set<unknown>(),
): Type[] {
  if (!importedModule || seenModules.has(importedModule)) return [];
  seenModules.add(importedModule);
  if (isForwardReference(importedModule)) {
    return listControllers(importedModule.forwardRef(), seenModules);
  }
  if (isDynamicModule(importedModule)) {
    return [
      ...listControllers(importedModule.module, seenModules),
      ...listControllersOf(importedModule, seenModules),
    ];
  }
  if (typeof importedModule !== 'function') return [];
  return listControllersOf(readModuleParts(importedModule), seenModules);
}

function listControllersOf(
  { imports = [], controllers = [] }: ModuleParts,
  seenModules: Set<unknown>,
): Type[] {
  return [
    ...controllers,
    ...imports.flatMap((imported) => listControllers(imported, seenModules)),
  ];
}

function readModuleParts(module: object): ModuleParts {
  return {
    imports: Reflect.getMetadata(MODULE_METADATA.IMPORTS, module),
    controllers: Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module),
  };
}

function isForwardReference(value: unknown): value is ForwardReferenceLike {
  return (value as ForwardReferenceLike).forwardRef !== undefined;
}

function isDynamicModule(value: unknown): value is DynamicModuleLike {
  return (value as DynamicModuleLike).module !== undefined;
}

function listChangingRoutes(controllers: readonly Type[]): Route[] {
  return controllers.flatMap((controller) =>
    listHandlers(controller)
      .filter((handler) => !LOOKING_METHODS.has(readMethod(handler)))
      .flatMap((handler) => listRoutesOf(controller, handler)),
  );
}

function listHandlers(controller: Type): object[] {
  return new MetadataScanner()
    .getAllMethodNames(controller.prototype)
    .map((name) => controller.prototype[name])
    .filter((member) => Reflect.hasMetadata(METHOD_METADATA, member));
}

function readMethod(handler: object): RequestMethod {
  return Reflect.getMetadata(METHOD_METADATA, handler);
}

function listRoutesOf(controller: Type, handler: object): Route[] {
  return readPaths(controller).flatMap((controllerPath) =>
    readPaths(handler).map((handlerPath) => ({
      method: RequestMethod[readMethod(handler)],
      path: joinPath(controllerPath, handlerPath),
    })),
  );
}

function readPaths(decorated: object): string[] {
  return [Reflect.getMetadata(PATH_METADATA, decorated) ?? ''].flat();
}

function joinPath(...parts: string[]): string {
  const segments = parts.flatMap((part) => part.split('/')).filter(Boolean);
  return `/${segments.join('/')}`;
}

// The guards the server really registers, but for the one that counts requests.
function listAppGuards(): Provider[] {
  const providers: Provider[] =
    Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? [];
  return providers.filter(
    (provider) =>
      'provide' in provider &&
      provider.provide === APP_GUARD &&
      !('useClass' in provider && provider.useClass === ThrottlerGuard),
  );
}

async function serve(
  controllers: Type[],
  guards: Provider[],
  isLeader: boolean,
): Promise<INestApplication> {
  const testingModule = await Test.createTestingModule({
    controllers,
    providers: [
      ...guards,
      { provide: HardwareService, useValue: { isLeader } },
      { provide: FollowedLeader, useValue: { name: null } },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  const app = testingModule.createNestApplication({ logger: false });
  await app.listen(0, '127.0.0.1');
  return app;
}

async function isRefusedToAFollower(
  address: string,
  { method, path }: Route,
): Promise<boolean> {
  const response = await fetch(
    address + path.replace(PATH_PARAMETER, ANY_PARAMETER),
    { method: method === 'ALL' ? 'POST' : method },
  );
  const answer = await response.json().catch(() => null);
  return (
    response.status === 409 &&
    answer?.code === ApiErrorCode.ControllerIsFollower
  );
}

async function sortByRefusal(
  controllers: Type[],
  { guards = listAppGuards(), isLeader = false } = {},
): Promise<{ refused: string[]; accepted: string[] }> {
  const app = await serve(controllers, guards, isLeader);
  const refused: string[] = [];
  const accepted: string[] = [];
  try {
    const address = await app.getUrl();
    for (const route of listChangingRoutes(controllers)) {
      const isRefused = await isRefusedToAFollower(address, route);
      (isRefused ? refused : accepted).push(`${route.method} ${route.path}`);
    }
  } finally {
    await app.close();
  }
  return { refused: refused.sort(), accepted: accepted.sort() };
}

@Controller('examples')
class ExampleController {
  @Get()
  look(): void {
    return;
  }

  @Post('new')
  change(): void {
    return;
  }

  @Post('marked')
  @ChangesOnlyThisBox()
  changeWithTheMarker(): void {
    return;
  }
}

describe('every changing endpoint of the server', () => {
  const controllers = listControllers(AppModule);

  it('is refused on a follower, but for the pinned few that change only this box', async () => {
    const { refused, accepted } = await sortByRefusal(controllers);

    expect(accepted).toEqual(CHANGE_ONLY_THIS_BOX);
    expect(refused).toEqual(
      expect.arrayContaining([
        'DELETE /devices/:id',
        'PATCH /devices/:id',
        'POST /devices/:id/force-on',
        'POST /devices/:id/off',
        'POST /devices/:id/on',
        'POST /nodes/:id/admit',
        'POST /nodes/:id/configuration',
        'POST /rules/evaluate',
        'POST /zones',
        'PUT /nodes/:id',
      ]),
    );
  });

  it('is never refused as a follower would on a leader', async () => {
    const { refused, accepted } = await sortByRefusal(controllers, {
      isLeader: true,
    });

    expect(refused).toEqual([]);
    expect(accepted).toHaveLength(listChangingRoutes(controllers).length);
  });
});

describe('the check itself', () => {
  it('finds a new endpoint refused without anyone listing it, and an unpinned marker', async () => {
    expect(await sortByRefusal([ExampleController])).toEqual({
      refused: ['POST /examples/new'],
      accepted: ['POST /examples/marked'],
    });
  });

  it('finds an endpoint nothing guards', async () => {
    const { accepted } = await sortByRefusal([ExampleController], {
      guards: [],
    });

    expect(accepted).toEqual(['POST /examples/marked', 'POST /examples/new']);
  });
});

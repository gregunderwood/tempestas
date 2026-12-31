import {
  Controller,
  Get,
  type INestApplication,
  Options,
  Post,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ApiErrorCode } from '@tempestas/domain';
import { HardwareService } from '../hardware/hardware.service';
import { FollowedLeader } from './followed-leader';
import {
  ChangesOnlyThisController,
  LeaderOnlyGuard,
} from './leader-only.guard';

let handledRequests: string[] = [];

@Controller('system-wide')
class SystemWideController {
  @Get()
  look(): string {
    handledRequests.push('look');
    return 'seen';
  }

  @Options()
  describeOptions(): string {
    handledRequests.push('options');
    return 'described';
  }

  @Post()
  change(): string {
    handledRequests.push('change');
    return 'changed';
  }

  @Post('this-controller')
  @ChangesOnlyThisController()
  changeThisController(): string {
    handledRequests.push('change this controller');
    return 'changed';
  }
}

@ChangesOnlyThisController()
@Controller('marked-as-a-whole')
class MarkedAsAWholeController {
  @Post()
  change(): string {
    handledRequests.push('change under a marked controller');
    return 'changed';
  }
}

describe('LeaderOnlyGuard', () => {
  let app: INestApplication;
  let address: string;

  async function serveAs(
    role: 'leader' | 'follower',
    leaderName: string | null = 'north-leader',
  ): Promise<void> {
    const testingModule = await Test.createTestingModule({
      controllers: [SystemWideController, MarkedAsAWholeController],
      providers: [
        { provide: APP_GUARD, useClass: LeaderOnlyGuard },
        { provide: HardwareService, useValue: { isLeader: role === 'leader' } },
        { provide: FollowedLeader, useValue: { name: leaderName } },
      ],
    }).compile();
    app = testingModule.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    address = await app.getUrl();
  }

  function send(method: string, path: string): Promise<Response> {
    return fetch(`${address}/${path}`, { method });
  }

  beforeEach(() => {
    handledRequests = [];
  });

  afterEach(() => app.close());

  it('refuses a change on a follower before its handler runs, naming the leader', async () => {
    await serveAs('follower');

    const refused = await send('POST', 'system-wide');

    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      code: ApiErrorCode.ControllerIsFollower,
      message:
        'This server is a follower, so nothing was changed. Make changes on north-leader.',
    });
    expect(handledRequests).toEqual([]);
  });

  it('says the leader when it has no name for it', async () => {
    await serveAs('follower', null);

    const refused = await send('POST', 'system-wide');

    expect((await refused.json()).message).toContain(
      'Make changes on the leader.',
    );
  });

  it('lets a follower look', async () => {
    await serveAs('follower');

    expect((await send('GET', 'system-wide')).status).toBe(200);
    expect((await send('HEAD', 'system-wide')).status).toBe(200);
    expect((await send('OPTIONS', 'system-wide')).status).toBe(200);
  });

  it('lets a follower change itself, where the handler says so', async () => {
    await serveAs('follower');

    expect((await send('POST', 'system-wide/this-controller')).status).toBe(
      201,
    );
  });

  it('does not take the marker from a controller, which would cover endpoints added later', async () => {
    await serveAs('follower');

    expect((await send('POST', 'marked-as-a-whole')).status).toBe(409);
    expect(handledRequests).toEqual([]);
  });

  it('refuses a leader nothing', async () => {
    await serveAs('leader');

    expect((await send('POST', 'system-wide')).status).toBe(201);
    expect((await send('POST', 'system-wide/this-controller')).status).toBe(
      201,
    );
    expect((await send('GET', 'system-wide')).status).toBe(200);
  });
});

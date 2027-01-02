import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ApiErrorCode, MachineKind } from '@tempestas/domain';
import { API_PREFIX } from '../common/api-prefix';
import { MachineJoinController } from './machine-join.controller';
import { MachineJoinService } from './machine-join.service';
import {
  makeMachinesBench,
  MADE_PASSWORD,
  type MachinesBench,
} from './machines.fixtures';
import { MachinesController } from './machines.controller';
import { MachinesService } from './machines.service';

const JOIN_ATTEMPTS_ALLOWED = 10;
const JOIN_PATH = '/machines/join';
const JOIN_PATH_OF_EARLIER_AGENTS = '/boxes/join';

// Over real HTTP, so each status and header is the one the caller gets.
describe('MachinesController', () => {
  let app: INestApplication;
  let baseUrl: string;
  let bench: MachinesBench;

  beforeEach(async () => {
    bench = makeMachinesBench();
    const testingModule = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }])],
      controllers: [MachinesController, MachineJoinController],
      providers: [
        { provide: MachinesService, useValue: bench.machines },
        { provide: MachineJoinService, useValue: bench.machineJoins },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = testingModule.createNestApplication({ logger: false });
    app.setGlobalPrefix(API_PREFIX);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/${API_PREFIX}`;
  });

  afterEach(() => app.close());

  function send(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  it('adds, lists, exchanges and cancels a machine', async () => {
    const added = await send('POST', '/machines', {
      name: 'bench-machine',
      kind: MachineKind.Agent,
    });
    expect(added.status).toBe(201);
    expect(added.headers.get('cache-control')).toBe('no-store');
    const { machine, code } = await added.json();

    const listed = await send('GET', '/machines');
    expect(await listed.json()).toEqual([machine]);

    const joined = await send('POST', JOIN_PATH, { code });
    expect(joined.status).toBe(200);
    expect(joined.headers.get('cache-control')).toBe('no-store');
    expect(await joined.json()).toMatchObject({
      nodeLogin: { password: MADE_PASSWORD },
    });

    expect((await send('DELETE', `/machines/${machine.id}`)).status).toBe(204);
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it('stops a guesser with 429 long before the other routes', async () => {
    for (let attempt = 0; attempt < JOIN_ATTEMPTS_ALLOWED; attempt += 1) {
      const guess = await send('POST', JOIN_PATH, { code: '0000-0000' });
      expect(guess.status).toBe(403);
      expect((await guess.json()).code).toBe(ApiErrorCode.JoinCodeRefused);
    }
    expect((await send('POST', JOIN_PATH, { code: '0000-0000' })).status).toBe(
      429,
    );
    expect((await send('GET', '/machines')).status).toBe(200);
  });

  it('lets an agent from before the machines address join at the old one', async () => {
    const added = await send('POST', '/machines', {
      name: 'bench-machine',
      kind: MachineKind.Agent,
    });
    const { code } = await added.json();

    const joined = await send('POST', JOIN_PATH_OF_EARLIER_AGENTS, { code });

    expect(joined.status).toBe(200);
    expect(joined.headers.get('cache-control')).toBe('no-store');
    expect(await joined.json()).toMatchObject({
      nodeId: 'bench-machine',
      nodeLogin: { password: MADE_PASSWORD },
    });
    expect((await send('POST', JOIN_PATH, { code })).status).toBe(403);
  });

  it('counts a guess at either join address against the one limit', async () => {
    for (let attempt = 0; attempt < JOIN_ATTEMPTS_ALLOWED; attempt += 1) {
      const path = attempt % 2 === 0 ? JOIN_PATH : JOIN_PATH_OF_EARLIER_AGENTS;
      expect((await send('POST', path, { code: '0000-0000' })).status).toBe(
        403,
      );
    }

    for (const path of [JOIN_PATH, JOIN_PATH_OF_EARLIER_AGENTS]) {
      expect((await send('POST', path, { code: '0000-0000' })).status).toBe(
        429,
      );
    }
  });

  it('answers nothing else at the old address', async () => {
    expect((await send('GET', '/boxes')).status).toBe(404);
    expect((await send('GET', '/boxes/kinds')).status).toBe(404);
  });
});

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ApiErrorCode, BoxKind } from '@tempestas/domain';
import { API_PREFIX } from '../common/api-prefix';
import { BoxJoinService } from './box-join.service';
import {
  makeBoxesBench,
  MADE_PASSWORD,
  type BoxesBench,
} from './boxes.fixtures';
import { BoxesController } from './boxes.controller';
import { BoxesService } from './boxes.service';

const JOIN_ATTEMPTS_ALLOWED = 10;

// Over real HTTP, so each status and header is the one the caller gets.
describe('BoxesController', () => {
  let app: INestApplication;
  let baseUrl: string;
  let bench: BoxesBench;

  beforeEach(async () => {
    bench = makeBoxesBench();
    const testingModule = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }])],
      controllers: [BoxesController],
      providers: [
        { provide: BoxesService, useValue: bench.boxes },
        { provide: BoxJoinService, useValue: bench.boxJoins },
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
    baseUrl = `${await app.getUrl()}/${API_PREFIX}/boxes`;
  });

  afterEach(() => app.close());

  function send(method: string, path = '', body?: unknown): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  it('adds, lists, exchanges and cancels a box', async () => {
    const added = await send('POST', '', {
      name: 'bench-box',
      kind: BoxKind.Agent,
    });
    expect(added.status).toBe(201);
    expect(added.headers.get('cache-control')).toBe('no-store');
    const { box, code } = await added.json();

    const listed = await send('GET');
    expect(await listed.json()).toEqual([box]);

    const joined = await send('POST', '/join', { code });
    expect(joined.status).toBe(200);
    expect(joined.headers.get('cache-control')).toBe('no-store');
    expect(await joined.json()).toMatchObject({
      nodeLogin: { password: MADE_PASSWORD },
    });

    expect((await send('DELETE', `/${box.id}`)).status).toBe(204);
    expect(bench.brokerLogins.held.size).toBe(0);
  });

  it('stops a guesser with 429 long before the other routes', async () => {
    for (let attempt = 0; attempt < JOIN_ATTEMPTS_ALLOWED; attempt += 1) {
      const guess = await send('POST', '/join', { code: '0000-0000' });
      expect(guess.status).toBe(403);
      expect((await guess.json()).code).toBe(ApiErrorCode.JoinCodeRefused);
    }
    expect((await send('POST', '/join', { code: '0000-0000' })).status).toBe(
      429,
    );
    expect((await send('GET')).status).toBe(200);
  });
});

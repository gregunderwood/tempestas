import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ApiErrorCode } from '@tempestas/domain';
import { API_PREFIX } from '../common/api-prefix';
import { SystemClock } from '../common/clock';
import { SyncNowService } from './sync-now.service';
import { SystemController } from './system.controller';
import { SystemSettings } from './system-settings';
import { SYSTEM_CLOCK, SystemStatusService } from './system-status.service';

// Over real HTTP, so the status codes are the ones a browser and the hub see.
describe('SystemController', () => {
  let app: INestApplication;
  let syncNowUrl: string;
  let mirrorFolder: string;
  let sourceFolder: string;
  let unitLinksFolder: string;

  async function startWith(requestFolder: string): Promise<void> {
    const testingModule = await Test.createTestingModule({
      controllers: [SystemController],
      providers: [
        {
          provide: SyncNowService,
          useValue: new SyncNowService(
            new SystemSettings(
              new ConfigService({
                TEMPESTAS_MIRROR_SYNC_REQUESTS: requestFolder,
                TEMPESTAS_APT_SOURCE_FILE: join(
                  sourceFolder,
                  'tempestas.sources',
                ),
                TEMPESTAS_SYSTEMD_UNIT_LINKS: unitLinksFolder,
              }),
            ),
            {
              noteSyncRequested: () => undefined,
            } as unknown as SystemStatusService,
            new SystemClock(),
          ),
        },
        { provide: SYSTEM_CLOCK, useClass: SystemClock },
      ],
    }).compile();
    app = testingModule.createNestApplication({ logger: false });
    app.setGlobalPrefix(API_PREFIX);
    await app.listen(0, '127.0.0.1');
    syncNowUrl = `${await app.getUrl()}/${API_PREFIX}/system/sync-now`;
  }

  beforeEach(() => {
    mirrorFolder = mkdtempSync(join(tmpdir(), 'sync-now-http-'));
    sourceFolder = mkdtempSync(join(tmpdir(), 'sync-now-http-source-'));
    writeFileSync(
      join(sourceFolder, 'tempestas.sources'),
      'Types: deb\nURIs: http://127.0.0.1:8642/release/\nSuites: ./\n',
    );
    unitLinksFolder = mkdtempSync(join(tmpdir(), 'sync-now-http-units-'));
    for (const link of [
      'timers.target.wants/tempestas-mirror-sync.timer',
      'paths.target.wants/tempestas-mirror-sync-request.path',
    ]) {
      mkdirSync(dirname(join(unitLinksFolder, link)), { recursive: true });
      writeFileSync(join(unitLinksFolder, link), '');
    }
  });

  afterEach(async () => {
    await app.close();
    rmSync(mirrorFolder, { recursive: true, force: true });
    rmSync(sourceFolder, { recursive: true, force: true });
    rmSync(unitLinksFolder, { recursive: true, force: true });
  });

  it('accepts Sync now with 202, then answers 409 while it waits', async () => {
    await startWith(mirrorFolder);

    const accepted = await fetch(syncNowUrl, { method: 'POST' });
    const waiting = await fetch(syncNowUrl, { method: 'POST' });

    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toHaveProperty('requestedAt');
    expect(waiting.status).toBe(409);
    expect(await waiting.json()).toMatchObject({
      code: ApiErrorCode.SyncAlreadyRequested,
    });
  });

  it('answers 503 on a box with no mirror', async () => {
    await startWith(join(mirrorFolder, 'missing'));

    const refused = await fetch(syncNowUrl, { method: 'POST' });

    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({
      code: ApiErrorCode.SyncNowUnavailable,
    });
  });
});

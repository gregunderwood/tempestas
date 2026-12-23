import { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiErrorCode } from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import { SyncNowService } from './sync-now.service';
import { SystemSettings } from './system-settings';
import type { SystemStatusService } from './system-status.service';

const NOW = new Date('2026-12-22T16:00:00.000Z');
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

let mirrorFolder: string;

beforeEach(() => {
  mirrorFolder = mkdtempSync(join(tmpdir(), 'sync-now-'));
});

afterEach(() => {
  chmodSync(mirrorFolder, 0o700);
  rmSync(mirrorFolder, { recursive: true, force: true });
});

function makeService(requestFolder = mirrorFolder) {
  const noteSyncRequested = vi.fn();
  const service = new SyncNowService(
    new SystemSettings(
      new ConfigService({ TEMPESTAS_MIRROR_SYNC_REQUESTS: requestFolder }),
    ),
    { noteSyncRequested } as unknown as SystemStatusService,
    new FixedClock(NOW),
  );
  return { service, noteSyncRequested };
}

function catchRefusal(action: () => unknown): HttpException {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof HttpException) {
      return error;
    }
    throw error;
  }
  throw new Error('it was not refused');
}

describe('SyncNowService', () => {
  it('leaves one request the mirror’s root unit accepts, and nothing else', () => {
    const { service, noteSyncRequested } = makeService();

    expect(service.requestSync()).toEqual({ requestedAt: NOW.toISOString() });

    expect(readdirSync(mirrorFolder)).toEqual(['request']);
    const request = readFileSync(join(mirrorFolder, 'request'), 'utf8');
    expect(request).toMatch(/\n$/);
    expect(request.trimEnd()).toMatch(REQUEST_ID_PATTERN);
    expect(noteSyncRequested).toHaveBeenCalledWith(NOW);
  });

  it('refuses a second while the first still waits', () => {
    const { service } = makeService();
    service.requestSync();

    const refusal = catchRefusal(() => service.requestSync());

    expect(refusal.getStatus()).toBe(409);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.SyncAlreadyRequested,
    });
  });

  it('accepts another once the mirror has taken the first', () => {
    const { service } = makeService();
    service.requestSync();
    rmSync(join(mirrorFolder, 'request'));

    expect(() => service.requestSync()).not.toThrow();
  });

  // A follower has no mirror; a request there would wait for a reader that never comes.
  it('refuses plainly on a box with no mirror, and leaves nothing', () => {
    const missingFolder = join(mirrorFolder, 'no-mirror-here');
    const { service, noteSyncRequested } = makeService(missingFolder);

    const refusal = catchRefusal(() => service.requestSync());

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.SyncNowUnavailable,
      message: `This box runs no apt mirror that takes a Sync now: ${missingFolder} is missing.`,
    });
    expect(existsSync(missingFolder)).toBe(false);
    expect(noteSyncRequested).not.toHaveBeenCalled();
  });

  it('refuses when it cannot write the request, and leaves no part of one', () => {
    writeFileSync(join(mirrorFolder, 'keep'), '');
    chmodSync(mirrorFolder, 0o500);
    const { service } = makeService();

    const refusal = catchRefusal(() => service.requestSync());

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.SyncNowUnavailable,
    });
    expect(readdirSync(mirrorFolder)).toEqual(['keep']);
  });
});

import { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  MIRROR_SYNC_TIMER_LINK,
  MIRROR_SYNC_WATCHER_LINK,
} from '@tempestas/machine-upgrade';
import { ApiErrorCode } from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import { SyncNowService } from './sync-now.service';
import { SystemSettings } from './system-settings';
import type { SystemStatusService } from './system-status.service';

const NOW = new Date('2026-12-22T16:00:00.000Z');
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

const OWN_MIRROR_URI = 'http://127.0.0.1:8642/release/';
const LEADERS_MIRROR_URI = 'http://leader:8642/release/';

let mirrorFolder: string;
let sourceFolder: string;
let unitLinksFolder: string;

beforeEach(() => {
  mirrorFolder = mkdtempSync(join(tmpdir(), 'sync-now-'));
  sourceFolder = mkdtempSync(join(tmpdir(), 'sync-now-source-'));
  unitLinksFolder = mkdtempSync(join(tmpdir(), 'sync-now-units-'));
  writeSource(OWN_MIRROR_URI);
  enableUnit(MIRROR_SYNC_TIMER_LINK);
  enableUnit(MIRROR_SYNC_WATCHER_LINK);
});

afterEach(() => {
  chmodSync(mirrorFolder, 0o700);
  rmSync(mirrorFolder, { recursive: true, force: true });
  rmSync(sourceFolder, { recursive: true, force: true });
  rmSync(unitLinksFolder, { recursive: true, force: true });
});

function enableUnit(link: string): void {
  const linkFile = join(unitLinksFolder, link);
  mkdirSync(dirname(linkFile), { recursive: true });
  symlinkSync('/lib/systemd/system/a-unit-only-systemd-reads', linkFile);
}

function sourceFile(): string {
  return join(sourceFolder, 'tempestas.sources');
}

function writeSource(uri: string): void {
  writeFileSync(
    sourceFile(),
    `Types: deb\nURIs: ${uri}\nSuites: ./\nSigned-By: /usr/share/keyrings/tempestas-archive-keyring.gpg\n`,
  );
}

function makeService(requestFolder = mirrorFolder) {
  const noteSyncRequested = vi.fn();
  const service = new SyncNowService(
    new SystemSettings(
      new ConfigService({
        TEMPESTAS_MIRROR_SYNC_REQUESTS: requestFolder,
        TEMPESTAS_APT_SOURCE_FILE: sourceFile(),
        TEMPESTAS_SYSTEMD_UNIT_LINKS: unitLinksFolder,
      }),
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
  it('refuses plainly on a machine with no mirror, and leaves nothing', () => {
    const missingFolder = join(mirrorFolder, 'no-mirror-here');
    const { service, noteSyncRequested } = makeService(missingFolder);

    const refusal = catchRefusal(() => service.requestSync());

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.SyncNowUnavailable,
      message: `This machine runs no apt mirror that takes a Sync now: ${missingFolder} is missing.`,
    });
    expect(existsSync(missingFolder)).toBe(false);
    expect(noteSyncRequested).not.toHaveBeenCalled();
  });

  // A joining machine installs a mirror of its own, but its apt reads the leader's, which that mirror never syncs.
  it('refuses on a machine whose apt reads another machine’s mirror, though it runs one too, and leaves nothing', () => {
    writeSource(LEADERS_MIRROR_URI);
    const { service, noteSyncRequested } = makeService();

    const refusal = catchRefusal(() => service.requestSync());

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.SyncNowUnavailable,
      message:
        'apt on this machine reads releases from the mirror on leader, not its own: ask for Sync now there.',
    });
    expect(readdirSync(mirrorFolder)).toEqual([]);
    expect(noteSyncRequested).not.toHaveBeenCalled();
  });

  // Turned off by hand, then on again with systemctl, the mirror takes Sync now at once: nothing else needs remaking.
  it.each([
    [
      'the mirror',
      MIRROR_SYNC_TIMER_LINK,
      'The mirror on this machine is turned off',
    ],
    [
      'its Sync now watcher',
      MIRROR_SYNC_WATCHER_LINK,
      'The mirror’s Sync now watcher is turned off',
    ],
  ])(
    'refuses while %s is turned off by hand, leaves nothing, and accepts once it is turned back on',
    (_description, link, refusalStart) => {
      rmSync(join(unitLinksFolder, link));
      const { service, noteSyncRequested } = makeService();

      const refusal = catchRefusal(() => service.requestSync());

      expect(refusal.getStatus()).toBe(503);
      expect(refusal.getResponse()).toMatchObject({
        code: ApiErrorCode.SyncNowUnavailable,
        message: expect.stringContaining(refusalStart),
      });
      expect(readdirSync(mirrorFolder)).toEqual([]);
      expect(noteSyncRequested).not.toHaveBeenCalled();

      enableUnit(link);
      expect(() => service.requestSync()).not.toThrow();
    },
  );

  it('refuses on a machine with no tempestas apt source, and leaves nothing', () => {
    rmSync(sourceFile());
    const { service } = makeService();

    const refusal = catchRefusal(() => service.requestSync());

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toMatchObject({
      code: ApiErrorCode.SyncNowUnavailable,
    });
    expect(readdirSync(mirrorFolder)).toEqual([]);
  });

  it.each([
    ['loopback by name', 'http://localhost:8642/release/'],
    ['loopback over IPv6', 'http://[::1]:8642/release/'],
    ['the machine’s own name', `http://${hostname()}:8642/release/`],
  ])('accepts a source on this machine’s mirror by %s', (_description, uri) => {
    writeSource(uri);
    const { service } = makeService();

    expect(() => service.requestSync()).not.toThrow();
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

import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { ApiErrorCode } from '@tempestas/domain';
import { catchRefusal } from '../../testing/catch-refusal';
import { HubSystemSettings } from './hub-system-settings';
import { NUWA_REQUEST_FILE, NuwaUpgradePath } from './nuwa-upgrade-path';

describe('NuwaUpgradePath', () => {
  let requestFolder: string;
  let statusFile: string;

  beforeEach(() => {
    requestFolder = mkdtempSync(join(tmpdir(), 'nuwa-requests-'));
    statusFile = join(requestFolder, 'status.json');
  });

  afterEach(() => {
    rmSync(requestFolder, { recursive: true, force: true });
  });

  function makePath(settings: Record<string, string> = {}): NuwaUpgradePath {
    return new NuwaUpgradePath(
      new HubSystemSettings(
        new ConfigService({
          HUB_UPGRADER: 'nuwa',
          HUB_RELEASE_REQUESTS: requestFolder,
          HUB_RELEASE_STATUS_FILE: statusFile,
          ...settings,
        }),
      ),
    );
  }

  it('leaves the release’s tag on one line, and nothing else, and reads it back while it waits', async () => {
    const path = makePath();
    path.requestUpgrade('0.6.0', false);

    expect(readdirSync(requestFolder)).toEqual([NUWA_REQUEST_FILE]);
    expect(readFileSync(join(requestFolder, NUWA_REQUEST_FILE), 'utf8')).toBe(
      'v0.6.0\n',
    );
    expect(await path.readPendingUpgrade()).toMatchObject({
      request: '',
      release: '0.6.0',
    });
  });

  it('leaves no second request while one waits or installs', () => {
    const path = makePath();
    expect(catchRefusal(() => path.requestUpgrade('0.6.0', true)).code).toBe(
      ApiErrorCode.UpgradeAlreadyRequested,
    );
    expect(readdirSync(requestFolder)).toEqual([]);

    path.requestUpgrade('0.6.0', false);
    expect(catchRefusal(() => path.requestUpgrade('0.6.0', false)).code).toBe(
      ApiErrorCode.UpgradeAlreadyRequested,
    );
  });

  it('says so when the request cannot be written', () => {
    const path = makePath({
      HUB_RELEASE_REQUESTS: join(requestFolder, 'gone'),
    });

    expect(
      catchRefusal(() => path.requestUpgrade('0.6.0', false)).message,
    ).toContain('The hub cannot leave a release request in');
  });

  it('is not ready on a host that mounts no request folder', async () => {
    const path = makePath({
      HUB_RELEASE_REQUESTS: join(requestFolder, 'gone'),
    });

    const { refusals } = await path.readHostReadiness();
    expect(refusals.map((refusal) => refusal.message)).toEqual([
      `The hub’s host takes no release requests: ${join(requestFolder, 'gone')} is not mounted.`,
    ]);
  });

  it('reads nuwa’s status as the upgrade’s outcome', async () => {
    writeFileSync(
      statusFile,
      JSON.stringify({
        requested: 'v0.6.0',
        previous: 'v0.5.0',
        state: 'rolled-back',
        reason: 'The release never became healthy. v0.5.0 is serving again.',
        updatedAt: '2026-12-26T16:00:05Z',
      }),
    );

    expect(await makePath().readUpgradeOutcome()).toMatchObject({
      release: '0.6.0',
      state: 'rolled-back',
    });
  });

  it('has no mirror to sync', () => {
    expect(catchRefusal(() => makePath().requestSync()).code).toBe(
      ApiErrorCode.SyncNowUnavailable,
    );
  });

  describe('with a GitHub that does not answer with a release', () => {
    let github: Server;

    beforeEach(async () => {
      github = createServer((_request, response) => response.end('[]'));
      await new Promise<void>((resolve) =>
        github.listen(0, '127.0.0.1', () => resolve()),
      );
    });

    afterEach(() => {
      github.close();
    });

    it('says why, and offers nothing', async () => {
      const { port } = github.address() as AddressInfo;
      const latestReleaseUrl = `http://127.0.0.1:${port}/releases/latest`;
      const path = makePath({ HUB_LATEST_RELEASE_URL: latestReleaseUrl });

      expect(await path.readReleaseSource()).toEqual({
        sourceUri: latestReleaseUrl,
        available: null,
        problem: `${latestReleaseUrl} did not answer with a release.`,
        mirrorSync: null,
      });
      expect((await path.readHostReadiness()).refusals).toEqual([]);
    });
  });
});

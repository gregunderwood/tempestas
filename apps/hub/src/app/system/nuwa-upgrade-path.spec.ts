import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { ApiErrorCode } from '@tempestas/domain';
import { HUB_STAGED_MARKER } from '@tempestas/release-source';
import { catchRefusal } from '../../testing/catch-refusal';
import { HubSystemSettings } from './hub-system-settings';
import { NUWA_REQUEST_FILE, NuwaUpgradePath } from './nuwa-upgrade-path';

vi.mock('@tempestas/release-source', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tempestas/release-source')>()),
  verifyWithGpgv: () => async (text: Buffer) => text.toString('utf8'),
}));

const PACKAGES =
  'Package: tempestas-hub\nVersion: 0.6.0\nArchitecture: amd64\nFilename: pool/v0.6.0/tempestas-hub_0.6.0_amd64.deb\n';
const PACKAGES_SHA256 = createHash('sha256').update(PACKAGES).digest('hex');
const RELEASE_FILES: Readonly<Record<string, string>> = {
  '/InRelease': `Date: Sat, 26 Dec 2026 15:00:00 UTC\nSHA256:\n ${PACKAGES_SHA256} ${PACKAGES.length} Packages\n`,
  '/Packages': PACKAGES,
};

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
      request: null,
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

  it('takes back a request left by then, and takes the next one', () => {
    const path = makePath();
    const requestFile = join(requestFolder, NUWA_REQUEST_FILE);
    const leftAt = new Date('2026-12-26T16:00:00Z');
    path.requestUpgrade('0.6.0', false);
    utimesSync(requestFile, leftAt, leftAt);

    expect(path.takeBackRequest(new Date(leftAt.getTime() - 1))).toBe(false);
    expect(readdirSync(requestFolder)).toEqual([NUWA_REQUEST_FILE]);

    expect(path.takeBackRequest(leftAt)).toBe(true);
    expect(readdirSync(requestFolder)).toEqual([]);

    path.requestUpgrade('0.6.0', false);
    expect(readFileSync(requestFile, 'utf8')).toBe('v0.6.0\n');
  });

  it('takes nothing back once the host has taken the request', () => {
    expect(makePath().takeBackRequest(new Date())).toBe(false);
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

  describe('with a release on GitHub', () => {
    let github: Server;
    let latestReleaseUrl: string;
    let assets: string[];

    beforeEach(async () => {
      github = createServer((request, response) =>
        response.end(RELEASE_FILES[request.url ?? ''] ?? describeRelease()),
      );
      await new Promise<void>((resolve) =>
        github.listen(0, '127.0.0.1', () => resolve()),
      );
      latestReleaseUrl = `${githubAddress()}/latest`;
    });

    afterEach(() => {
      github.close();
    });

    function githubAddress(): string {
      return `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
    }

    function describeRelease(): string {
      return JSON.stringify({
        tag_name: 'v0.6.0',
        body: null,
        assets: assets.map((name) => ({
          name,
          browser_download_url: `${githubAddress()}/${name}`,
        })),
      });
    }

    it('calls it not ready until its hub images are staged, then ready', async () => {
      const path = makePath({ HUB_LATEST_RELEASE_URL: latestReleaseUrl });
      assets = ['InRelease', 'Packages'];
      expect((await path.readReleaseSource()).available).toMatchObject({
        version: '0.6.0',
        notReadyReason:
          '0.6.0 is published, but its hub images are not on the hub’s host yet, so it is not ready to install.',
      });

      assets = ['InRelease', 'Packages', HUB_STAGED_MARKER];
      const { available } = await path.readReleaseSource();
      expect(available?.version).toBe('0.6.0');
      expect(available?.notReadyReason).toBeUndefined();
    });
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

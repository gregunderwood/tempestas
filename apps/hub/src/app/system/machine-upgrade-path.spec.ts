import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { UPGRADE_REQUEST_FILE } from '@tempestas/machine-upgrade';
import { ApiErrorCode, DeviceRole } from '@tempestas/domain';
import { catchRefusal } from '../../testing/catch-refusal';
import { MachineUpgradePath } from './machine-upgrade-path';
import { HubSystemSettings } from './hub-system-settings';

const TAKES_HUB_REQUESTS = '0.6.0';
const ANOTHER_USER_ID = 65_533;
const UNANSWERED_CONTROLLER = 'http://127.0.0.1:9';

describe('MachineUpgradePath', () => {
  let machine: string;
  let requestFolder: string;
  let controller: Server;
  let controllerUrl: string;
  let devices: unknown;

  beforeEach(async () => {
    machine = mkdtempSync(join(tmpdir(), 'hub-machine-'));
    requestFolder = join(machine, 'requests');
    mkdirSync(requestFolder);
    devices = [];
    controller = createServer((_request, response) =>
      response.end(JSON.stringify(devices)),
    );
    await new Promise<void>((resolve) =>
      controller.listen(0, '127.0.0.1', () => resolve()),
    );
    controllerUrl = `http://127.0.0.1:${(controller.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    controller.close();
    rmSync(machine, { recursive: true, force: true });
  });

  function describeHubRequests(name: string, version: string): string {
    return name === 'tempestas-upgrade' && version === TAKES_HUB_REQUESTS
      ? 'X-Tempestas-Hub-Requests: release-only\n'
      : '';
  }

  function installPackages(packages: Record<string, string>): void {
    writeFileSync(
      join(machine, 'dpkg-status'),
      Object.entries(packages)
        .map(
          ([name, version]) =>
            `Package: ${name}\nStatus: install ok installed\nVersion: ${version}\n${describeHubRequests(name, version)}`,
        )
        .join('\n'),
    );
  }

  function makePath(settings: Record<string, string> = {}): MachineUpgradePath {
    return new MachineUpgradePath(
      new HubSystemSettings(
        new ConfigService({
          TEMPESTAS_DPKG_STATUS_FILE: join(machine, 'dpkg-status'),
          TEMPESTAS_UPGRADE_REQUESTS: requestFolder,
          TEMPESTAS_UPGRADE_STATUS_FILE: join(machine, 'status.json'),
          TEMPESTAS_APT_SOURCE_FILE: join(machine, 'tempestas.sources'),
          HUB_LOCAL_CONTROLLER_URL: controllerUrl,
          ...settings,
        }),
      ),
    );
  }

  async function listRefusals(path: MachineUpgradePath): Promise<string[]> {
    return (await path.readHostReadiness()).refusals.map(
      (refusal) => refusal.message,
    );
  }

  describe('on a machine that runs only the hub', () => {
    beforeEach(() =>
      installPackages({
        'tempestas-hub': '0.5.0',
        'tempestas-upgrade': TAKES_HUB_REQUESTS,
      }),
    );

    it('is ready, with nothing else to warn of, and never asks for a controller', async () => {
      const path = makePath({
        HUB_LOCAL_CONTROLLER_URL: UNANSWERED_CONTROLLER,
      });

      expect(await path.readHostReadiness()).toEqual({
        refusals: [],
        caution: null,
        upgradeUnit: {
          version: TAKES_HUB_REQUESTS,
          predatesReleaseRequests: false,
        },
      });
    });

    it('leaves a release request the upgrade unit takes, once', () => {
      const path = makePath();
      const pending = path.requestUpgrade('0.6.0', false);

      expect(
        readFileSync(join(requestFolder, UPGRADE_REQUEST_FILE), 'utf8'),
      ).toBe(`${pending.request} release 0.6.0\n`);
      expect(catchRefusal(() => path.requestUpgrade('0.6.0', false)).code).toBe(
        ApiErrorCode.UpgradeAlreadyRequested,
      );
    });

    it('takes back a request the unit never took, and takes the next one', () => {
      const path = makePath();
      const requestFile = join(requestFolder, UPGRADE_REQUEST_FILE);
      const leftAt = new Date('2026-12-26T16:00:00Z');
      path.requestUpgrade('0.6.0', false);
      utimesSync(requestFile, leftAt, leftAt);

      expect(path.takeBackRequest(leftAt)).toBe(true);
      expect(existsSync(requestFile)).toBe(false);

      path.requestUpgrade('0.6.0', false);
      expect(existsSync(requestFile)).toBe(true);
    });

    it('leaves a request the server left alone', () => {
      const path = makePath();
      path.requestUpgrade('0.6.0', false);
      vi.spyOn(process as { getuid(): number }, 'getuid').mockReturnValue(
        ANOTHER_USER_ID,
      );

      expect(path.takeBackRequest(new Date(Date.now() + 1_000))).toBe(false);
      expect(existsSync(join(requestFolder, UPGRADE_REQUEST_FILE))).toBe(true);
    });

    it('leaves nothing while an upgrade installs', () => {
      const path = makePath();

      expect(catchRefusal(() => path.requestUpgrade('0.6.0', true)).code).toBe(
        ApiErrorCode.UpgradeAlreadyRequested,
      );
      expect(existsSync(join(requestFolder, UPGRADE_REQUEST_FILE))).toBe(false);
    });

    it('refuses Sync now on a machine whose apt reads no mirror', () => {
      expect(catchRefusal(() => makePath().requestSync()).code).toBe(
        ApiErrorCode.SyncNowUnavailable,
      );
    });
  });

  it('says to install the upgrade unit on a machine without one', async () => {
    installPackages({ 'tempestas-hub': '0.5.0' });

    expect(await listRefusals(makePath())).toEqual([
      'This machine has no upgrade unit to install a release. Install it with sudo apt install tempestas-upgrade.',
    ]);
  });

  it('says to upgrade a unit older than release requests', async () => {
    installPackages({ 'tempestas-upgrade': '0.4.0' });

    expect(await listRefusals(makePath())).toEqual([
      'This machine’s tempestas-upgrade 0.4.0 is older than release requests. Upgrade it first with sudo apt install tempestas-upgrade.',
    ]);
  });

  it('says to upgrade a unit that would take a single package from the hub', async () => {
    installPackages({ 'tempestas-upgrade': '0.5.0' });

    expect(await listRefusals(makePath())).toEqual([
      'This machine’s tempestas-upgrade 0.5.0 is too old to take a request from the hub. Upgrade it first with sudo apt install tempestas-upgrade.',
    ]);
  });

  it('is not ready when it cannot tell what else the machine runs', async () => {
    const [refusal] = await listRefusals(makePath());

    expect(refusal).toContain('so it cannot tell what else this machine runs');
  });

  describe('on a machine that also runs the controller', () => {
    beforeEach(() =>
      installPackages({
        'tempestas-hub': '0.5.0',
        'tempestas-server': '0.5.0',
        'tempestas-agent': '1.7.0',
        'tempestas-upgrade': TAKES_HUB_REQUESTS,
      }),
    );

    it('waits for a light that is on, naming it', async () => {
      devices = [{ name: 'Grow lights', role: DeviceRole.Lights, isOn: true }];

      const { refusals } = await makePath().readHostReadiness();
      expect(refusals.map((refusal) => refusal.code)).toEqual([
        ApiErrorCode.UpgradeBlockedByLights,
      ]);
      expect(refusals[0].message).toContain('Grow lights is on.');
    });

    it('is ready with everything off, and warns of the relays', async () => {
      devices = [{ name: 'Grow lights', role: DeviceRole.Lights, isOn: false }];

      const readiness = await makePath().readHostReadiness();
      expect(readiness.refusals).toEqual([]);
      expect(readiness.caution).toContain(
        'This machine also runs the controller',
      );
    });

    it.each([
      ['does not answer', { HUB_LOCAL_CONTROLLER_URL: UNANSWERED_CONTROLLER }],
      ['answers with something else', {}],
    ])(
      'is not ready when the controller %s',
      async (_case, settings: Record<string, string>) => {
        devices = { error: 'starting' };

        expect(await listRefusals(makePath(settings))).toEqual([
          'This machine also runs the controller, which does not answer, so the hub cannot tell whether a light is on. Bring the controller back first.',
        ]);
      },
    );
  });

  it('warns of a node’s relays on a machine that runs only its agent beside the hub', async () => {
    installPackages({
      'tempestas-agent': '1.7.0',
      'tempestas-upgrade': TAKES_HUB_REQUESTS,
    });

    expect((await makePath().readHostReadiness()).caution).toContain(
      'This machine also runs an agent',
    );
  });
});

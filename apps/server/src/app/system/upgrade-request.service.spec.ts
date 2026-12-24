import { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ApiErrorCode,
  DeviceRole,
  type Device,
  type UpgradeOutcome,
} from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import type { DevicesService } from '../devices/devices.service';
import { SystemSettings } from './system-settings';
import type { SystemStatusService } from './system-status.service';
import {
  UPGRADE_REQUEST_FILE,
  UpgradeRequestService,
} from './upgrade-request.service';

const NOW = new Date('2026-12-23T20:00:00.000Z');
const RELEASE_REQUEST_LINE = /^system-[0-9a-f-]{36} release 0\.5\.0\n$/;
const PRIVATE_FILE_MODE = 0o600;
const FILE_MODE_BITS = 0o777;

let requestFolder: string;

beforeEach(() => {
  requestFolder = mkdtempSync(join(tmpdir(), 'upgrade-requests-'));
});

afterEach(() => {
  chmodSync(requestFolder, 0o700);
  rmSync(requestFolder, { recursive: true, force: true });
});

function buildDevice(overrides: Partial<Device>): Device {
  return {
    id: 'device-1',
    nodeId: 'sim-pi',
    zoneId: 'zone-1',
    name: 'Grow lights',
    description: null,
    gpio: 4,
    onDelayDuration: 0,
    onAt: null,
    offAt: null,
    onLevel: 1,
    isOnWhenCutOff: null,
    rulesEnabled: false,
    role: DeviceRole.Lights,
    inputBtuPerHour: null,
    isOn: false,
    canTurnOn: true,
    canTurnOnAt: null,
    ...overrides,
  };
}

function buildInstalling(updatedAt: string): UpgradeOutcome {
  return {
    request: 'system-earlier',
    release: '0.5.0',
    package: null,
    version: null,
    state: 'installing',
    reason: '',
    packages: [],
    updatedAt,
  };
}

interface Setup {
  folder?: string;
  devices?: Device[];
  outcome?: UpgradeOutcome | null;
}

function makeService(setup: Setup = {}) {
  const refresh = vi.fn(async () => undefined);
  const service = new UpgradeRequestService(
    new SystemSettings(
      new ConfigService({
        TEMPESTAS_UPGRADE_REQUESTS: setup.folder ?? requestFolder,
      }),
    ),
    { refresh } as unknown as SystemStatusService,
    {
      findAll: async () => setup.devices ?? [],
    } as unknown as DevicesService,
    new FixedClock(NOW),
    async () => setup.outcome ?? null,
  );
  return { service, refresh };
}

async function catchRefusal(
  attempt: Promise<unknown>,
): Promise<{ status: number; code: string; message: string }> {
  try {
    await attempt;
  } catch (error: unknown) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code: string; message: string };
      return { status: error.getStatus(), ...body };
    }
    throw error;
  }
  throw new Error('The request was accepted');
}

function readRequest(): string {
  return readFileSync(join(requestFolder, UPGRADE_REQUEST_FILE), 'utf8');
}

describe('UpgradeRequestService', () => {
  it('leaves one release request line for the upgrade unit, only the server can read', async () => {
    const { service } = makeService();

    const accepted = await service.requestUpgrade('0.5.0');

    expect(readRequest()).toMatch(RELEASE_REQUEST_LINE);
    expect(readRequest()).toBe(`${accepted.request} release 0.5.0\n`);
    expect(
      statSync(join(requestFolder, UPGRADE_REQUEST_FILE)).mode & FILE_MODE_BITS,
    ).toBe(PRIVATE_FILE_MODE);
    expect(accepted).toEqual({
      request: accepted.request,
      release: '0.5.0',
      requestedAt: NOW.toISOString(),
    });
  });

  it('renames the request into place, leaving nothing half-written beside it', async () => {
    const { service } = makeService();

    await service.requestUpgrade('0.5.0-rc.2');

    expect(readdirSync(requestFolder)).toEqual([UPGRADE_REQUEST_FILE]);
  });

  it('reads the status again at once, so the page sees the request without waiting for a tick', async () => {
    const { service, refresh } = makeService();

    await service.requestUpgrade('0.5.0');

    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each(['0.5.0; rm -rf /', 'v0.5.0', '0.5.0 tempestas-agent', '0.5.0\n1'])(
    'refuses %j as no release version, writing nothing',
    async (release) => {
      const { service } = makeService();

      const refusal = await catchRefusal(service.requestUpgrade(release));

      expect(refusal.status).toBe(400);
      expect(refusal.code).toBe(ApiErrorCode.ValidationFailed);
      expect(readdirSync(requestFolder)).toEqual([]);
    },
  );

  it('refuses a second request while the first waits, keeping the first', async () => {
    const { service } = makeService();
    await service.requestUpgrade('0.5.0');
    const first = readRequest();

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(409);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeAlreadyRequested);
    expect(readRequest()).toBe(first);
  });

  it('refuses a request while the unit installs one', async () => {
    const { service } = makeService({
      outcome: buildInstalling('2026-12-23T19:55:00Z'),
    });

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(409);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeAlreadyRequested);
    expect(readdirSync(requestFolder)).toEqual([]);
  });

  it('takes a request over an installing a power cut left behind', async () => {
    const { service } = makeService({
      outcome: buildInstalling('2026-12-23T18:00:00Z'),
    });

    await service.requestUpgrade('0.5.0');

    expect(readRequest()).toMatch(RELEASE_REQUEST_LINE);
  });

  it('refuses while a lights device is on, naming it, and writes nothing', async () => {
    const { service } = makeService({
      devices: [
        buildDevice({ isOn: true }),
        buildDevice({
          id: 'burner',
          role: DeviceRole.Co2Generator,
          isOn: true,
        }),
      ],
    });

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(409);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeBlockedByLights);
    expect(refusal.message).toMatch(/^Grow lights is on\./);
    expect(readdirSync(requestFolder)).toEqual([]);
  });

  it('takes a request while lights are off and other devices run', async () => {
    const { service } = makeService({
      devices: [
        buildDevice({}),
        buildDevice({
          id: 'burner',
          role: DeviceRole.Co2Generator,
          isOn: true,
        }),
      ],
    });

    await service.requestUpgrade('0.5.0');

    expect(readRequest()).toMatch(RELEASE_REQUEST_LINE);
  });

  it('answers 503 on a box with no upgrade unit', async () => {
    const { service } = makeService({
      folder: join(requestFolder, 'not-installed'),
    });

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(503);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeUnavailable);
  });

  it('answers 503 when it cannot write the folder, leaving nothing behind', async () => {
    chmodSync(requestFolder, 0o500);
    const { service } = makeService();

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(503);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeUnavailable);
    chmodSync(requestFolder, 0o700);
    expect(readdirSync(requestFolder)).toEqual([]);
  });

  it('never clobbers a request another writer left', async () => {
    writeFileSync(
      join(requestFolder, UPGRADE_REQUEST_FILE),
      'nodes-page-42 tempestas-agent 1.6.0\n',
    );
    const { service } = makeService();

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.code).toBe(ApiErrorCode.UpgradeAlreadyRequested);
    expect(readRequest()).toBe('nodes-page-42 tempestas-agent 1.6.0\n');
  });
});

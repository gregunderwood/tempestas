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
  type AvailableRelease,
  type Device,
  type ReleaseStatus,
  type UnitFirstUpgrade,
  type UpgradeOutcome,
} from '@tempestas/domain';
import { UPGRADE_REQUEST_FILE } from '@tempestas/machine-upgrade';
import { FixedClock } from '../common/clock';
import type { DevicesService } from '../devices/devices.service';
import { SystemSettings } from './system-settings';
import type { SystemStatusService } from './system-status.service';
import { UpgradeRequestService } from './upgrade-request.service';

const NOW = new Date('2026-12-23T20:00:00.000Z');
const RELEASE_REQUEST_LINE = /^system-[0-9a-f-]{36} release 0\.5\.0\n$/;
const UNIT_STEP_LINE =
  /^system-[0-9a-f-]{36}-unit tempestas-upgrade 0\.5\.0\n$/;
const OLD_UNIT_VERSION = '0.4.0';
const NEW_UNIT_VERSION = '0.5.0~rc.1';
const REQUEST_FILE_MODE = 0o644;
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

function offer(
  version: string,
  unitVersion: string | null = version,
): AvailableRelease {
  return {
    version,
    signedAt: NOW.toISOString(),
    notes: null,
    packages: [
      { name: 'tempestas-server', version },
      ...(unitVersion
        ? [{ name: 'tempestas-upgrade', version: unitVersion }]
        : []),
    ],
    hubContractRange: null,
  };
}

// As v0.4.0's unit writes a one-package request's outcome.
function buildUnitStepOutcome(
  request: string,
  state: UpgradeOutcome['state'],
  reason = '',
): UpgradeOutcome {
  return {
    request,
    release: null,
    package: 'tempestas-upgrade',
    version: '0.5.0',
    state,
    reason,
    packages: [],
    updatedAt: '2026-12-23T19:59:00Z',
  };
}

interface Setup {
  folder?: string;
  devices?: Device[];
  outcome?: UpgradeOutcome | null;
  unitVersion?: string | null;
  available?: AvailableRelease | null;
}

/** Stands in for SystemStatusService's part in an upgrade: the offered release and the unit-first upgrade it keeps. */
function makeSystemStatus(available: AvailableRelease | null) {
  let unitFirst: UnitFirstUpgrade | null = null;
  return {
    refresh: vi.fn(async () => undefined),
    noteUnitFirstUpgrade: (upgrade: UnitFirstUpgrade | null) => {
      unitFirst = upgrade;
    },
    findUnitFirstUpgrade: () => unitFirst,
    findReleaseStatus: () => ({ available }) as ReleaseStatus,
  };
}

function makeService(setup: Setup = {}) {
  const systemStatus = makeSystemStatus(
    setup.available === undefined ? offer('0.5.0') : setup.available,
  );
  const state = {
    devices: setup.devices ?? [],
    outcome: setup.outcome ?? null,
  };
  const service = new UpgradeRequestService(
    new SystemSettings(
      new ConfigService({
        TEMPESTAS_UPGRADE_REQUESTS: setup.folder ?? requestFolder,
      }),
    ),
    systemStatus as unknown as SystemStatusService,
    {
      findAll: async () => state.devices,
    } as unknown as DevicesService,
    new FixedClock(NOW),
    async () => state.outcome,
    async () => setup.unitVersion ?? null,
  );
  return { service, refresh: systemStatus.refresh, systemStatus, state };
}

/** The unit takes the request out of its folder, as tempestas-upgrade.service does. */
function takeRequest(): void {
  rmSync(join(requestFolder, UPGRADE_REQUEST_FILE));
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
  it('leaves one release request line for the upgrade unit, which a hub beside the server can read too', async () => {
    const { service } = makeService();

    const accepted = await service.requestUpgrade('0.5.0');

    expect(readRequest()).toMatch(RELEASE_REQUEST_LINE);
    expect(readRequest()).toBe(`${accepted.request} release 0.5.0\n`);
    expect(
      statSync(join(requestFolder, UPGRADE_REQUEST_FILE)).mode & FILE_MODE_BITS,
    ).toBe(REQUEST_FILE_MODE);
    expect(accepted).toEqual({
      request: accepted.request,
      release: '0.5.0',
      requestedAt: NOW.toISOString(),
      unitRequest: null,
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

  it('answers 503 on a machine with no upgrade unit', async () => {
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

describe('UpgradeRequestService on a machine whose unit predates release requests', () => {
  it('asks for the unit first, at the version the signed index lists, and notes the release to follow', async () => {
    const { service, systemStatus } = makeService({
      unitVersion: OLD_UNIT_VERSION,
    });

    const accepted = await service.requestUpgrade('0.5.0');

    expect(readRequest()).toMatch(UNIT_STEP_LINE);
    expect(readRequest()).toBe(
      `${accepted.request}-unit tempestas-upgrade 0.5.0\n`,
    );
    expect(accepted.unitRequest).toBe(`${accepted.request}-unit`);
    expect(systemStatus.findUnitFirstUpgrade()).toEqual({
      request: accepted.request,
      release: '0.5.0',
      unitRequest: `${accepted.request}-unit`,
      unitVersion: '0.5.0',
      heldReason: null,
      isReleaseRequested: false,
    });
    expect(readdirSync(requestFolder)).toEqual([UPGRADE_REQUEST_FILE]);
  });

  it('takes the unit’s version from the index, in dpkg’s form, for a pre-release', async () => {
    const { service } = makeService({
      unitVersion: OLD_UNIT_VERSION,
      available: offer('0.5.0-rc.3', '0.5.0~rc.3'),
    });

    const accepted = await service.requestUpgrade('0.5.0-rc.3');

    expect(readRequest()).toBe(
      `${accepted.request}-unit tempestas-upgrade 0.5.0~rc.3\n`,
    );
  });

  it('asks for the release at once from a unit that takes release requests', async () => {
    const { service, systemStatus } = makeService({
      unitVersion: NEW_UNIT_VERSION,
    });

    await service.requestUpgrade('0.5.0');

    expect(readRequest()).toMatch(RELEASE_REQUEST_LINE);
    expect(systemStatus.findUnitFirstUpgrade()).toBeNull();
  });

  it('upgrades the unit first when asked, though its version could not be read', async () => {
    const { service } = makeService({ unitVersion: null });

    await service.requestUpgrade('0.5.0', true);

    expect(readRequest()).toMatch(UNIT_STEP_LINE);
  });

  it('asks for the release at once when asked for the unit first, but dpkg reads a unit that takes release requests', async () => {
    const { service, systemStatus } = makeService({
      unitVersion: NEW_UNIT_VERSION,
    });

    await service.requestUpgrade('0.5.0', true);

    expect(readRequest()).toMatch(RELEASE_REQUEST_LINE);
    expect(systemStatus.findUnitFirstUpgrade()).toBeNull();
  });

  it('refuses a release other than the one the source offers, writing nothing', async () => {
    const { service } = makeService({
      unitVersion: OLD_UNIT_VERSION,
      available: offer('0.6.0'),
    });

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(409);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeUnitTooOld);
    expect(readdirSync(requestFolder)).toEqual([]);
  });

  it('answers 503 when the source lists no unit to upgrade it with', async () => {
    const { service } = makeService({
      unitVersion: OLD_UNIT_VERSION,
      available: offer('0.5.0', null),
    });

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(503);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeUnavailable);
    expect(readdirSync(requestFolder)).toEqual([]);
  });

  it('refuses while a lights device is on, before either step', async () => {
    const { service } = makeService({
      unitVersion: OLD_UNIT_VERSION,
      devices: [buildDevice({ isOn: true })],
    });

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.code).toBe(ApiErrorCode.UpgradeBlockedByLights);
    expect(readdirSync(requestFolder)).toEqual([]);
  });

  it('refuses a second request while the unit step waits', async () => {
    const { service } = makeService({ unitVersion: OLD_UNIT_VERSION });
    await service.requestUpgrade('0.5.0');

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.status).toBe(409);
    expect(refusal.code).toBe(ApiErrorCode.UpgradeAlreadyRequested);
  });

  it('refuses a second request while the unit installs itself', async () => {
    const { service, state } = makeService({ unitVersion: OLD_UNIT_VERSION });
    const accepted = await service.requestUpgrade('0.5.0');
    takeRequest();
    state.outcome = buildUnitStepOutcome(
      accepted.unitRequest as string,
      'installing',
    );
    state.outcome.updatedAt = NOW.toISOString();

    const refusal = await catchRefusal(service.requestUpgrade('0.5.0'));

    expect(refusal.code).toBe(ApiErrorCode.UpgradeAlreadyRequested);
  });

  it('leaves the release request once the unit step installs, and nothing before', async () => {
    const { service, state, systemStatus } = makeService({
      unitVersion: OLD_UNIT_VERSION,
    });
    const accepted = await service.requestUpgrade('0.5.0');
    takeRequest();

    await service.continueUnitFirstUpgrade();
    expect(readdirSync(requestFolder)).toEqual([]);

    state.outcome = buildUnitStepOutcome(
      accepted.unitRequest as string,
      'installing',
    );
    await service.continueUnitFirstUpgrade();
    expect(readdirSync(requestFolder)).toEqual([]);

    state.outcome = buildUnitStepOutcome(
      accepted.unitRequest as string,
      'installed',
    );
    await service.continueUnitFirstUpgrade();
    expect(readRequest()).toBe(`${accepted.request} release 0.5.0\n`);
    expect(systemStatus.findUnitFirstUpgrade()).toMatchObject({
      request: accepted.request,
      isReleaseRequested: true,
    });
    expect(readdirSync(requestFolder)).toEqual([UPGRADE_REQUEST_FILE]);
  });

  it('leaves the release request only once, while it waits for the unit to name it', async () => {
    const { service, state } = makeService({ unitVersion: OLD_UNIT_VERSION });
    const accepted = await service.requestUpgrade('0.5.0');
    takeRequest();
    state.outcome = buildUnitStepOutcome(
      accepted.unitRequest as string,
      'installed',
    );
    await service.continueUnitFirstUpgrade();
    takeRequest();

    await service.continueUnitFirstUpgrade();

    expect(readdirSync(requestFolder)).toEqual([]);
  });

  it('holds the release if lights came on during the unit step, saying why, and writes nothing', async () => {
    const { service, state, systemStatus } = makeService({
      unitVersion: OLD_UNIT_VERSION,
    });
    const accepted = await service.requestUpgrade('0.5.0');
    takeRequest();
    state.devices = [buildDevice({ isOn: true })];
    state.outcome = buildUnitStepOutcome(
      accepted.unitRequest as string,
      'installed',
    );

    await service.continueUnitFirstUpgrade();
    await service.continueUnitFirstUpgrade();

    expect(readdirSync(requestFolder)).toEqual([]);
    expect(systemStatus.findUnitFirstUpgrade()?.heldReason).toMatch(
      /^Grow lights is on\./,
    );
  });

  it('sends no release request after a refused or failed unit step', async () => {
    for (const state of ['refused', 'failed'] as const) {
      const made = makeService({ unitVersion: OLD_UNIT_VERSION });
      const accepted = await made.service.requestUpgrade('0.5.0');
      takeRequest();
      made.state.outcome = buildUnitStepOutcome(
        accepted.unitRequest as string,
        state,
        'E: something',
      );

      await made.service.continueUnitFirstUpgrade();

      expect(readdirSync(requestFolder)).toEqual([]);
      expect(made.systemStatus.findUnitFirstUpgrade()).toBeNull();
    }
  });

  it('holds rather than clobber a request another writer left after the unit step', async () => {
    const { service, state, systemStatus } = makeService({
      unitVersion: OLD_UNIT_VERSION,
    });
    const accepted = await service.requestUpgrade('0.5.0');
    takeRequest();
    writeFileSync(
      join(requestFolder, UPGRADE_REQUEST_FILE),
      'nodes-page-42 tempestas-agent 1.6.0\n',
    );
    state.outcome = buildUnitStepOutcome(
      accepted.unitRequest as string,
      'installed',
    );

    await service.continueUnitFirstUpgrade();

    expect(readRequest()).toBe('nodes-page-42 tempestas-agent 1.6.0\n');
    expect(systemStatus.findUnitFirstUpgrade()?.heldReason).toBe(
      'An upgrade already waits for the upgrade unit to take it.',
    );
  });
});

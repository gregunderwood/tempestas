import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createInstalledVersionReader,
  describeUpgradeUnit,
  findInstalledField,
  findInstalledVersion,
  isPackagePresent,
} from './dpkg-status';

function describeEntry(name: string, status: string, version: string): string {
  return `Package: ${name}\nStatus: ${status}\nPriority: optional\nVersion: ${version}\nDescription: one line\n continued\n`;
}

const STATUS_TEXT = [
  describeEntry('apt', 'install ok installed', '3.0.3'),
  describeEntry('tempestas-upgrade', 'install ok installed', '0.4.0'),
  describeEntry('tempestas-mirror', 'deinstall ok config-files', '0.4.0'),
].join('\n');

describe('findInstalledVersion', () => {
  it('reads an installed package’s version', () => {
    expect(findInstalledVersion(STATUS_TEXT, 'tempestas-upgrade')).toBe(
      '0.4.0',
    );
  });

  it('is null for a package removed but not purged, or not listed', () => {
    expect(findInstalledVersion(STATUS_TEXT, 'tempestas-mirror')).toBeNull();
    expect(findInstalledVersion(STATUS_TEXT, 'tempestas-hub')).toBeNull();
  });
});

describe('findInstalledField', () => {
  it('reads a field the package has, and is null for one it lacks', () => {
    expect(
      findInstalledField(STATUS_TEXT, 'tempestas-upgrade', 'Priority'),
    ).toBe('optional');
    expect(
      findInstalledField(STATUS_TEXT, 'tempestas-upgrade', 'Homepage'),
    ).toBeNull();
  });

  it('is null for a package removed but not purged', () => {
    expect(
      findInstalledField(STATUS_TEXT, 'tempestas-mirror', 'Priority'),
    ).toBeNull();
  });
});

describe('isPackagePresent', () => {
  it.each([
    ['install ok installed', true],
    ['install ok half-configured', true],
    ['install ok unpacked', true],
    ['deinstall ok config-files', false],
  ])('answers for a package in the state "%s"', (state, isPresent) => {
    const statusText = describeEntry('tempestas-server', state, '0.5.0');
    expect(isPackagePresent(statusText, 'tempestas-server')).toBe(isPresent);
  });

  it('is false for a package dpkg never listed', () => {
    expect(isPackagePresent(STATUS_TEXT, 'tempestas-server')).toBe(false);
  });
});

describe('createInstalledVersionReader', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'dpkg-status-'));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('reads the file again only once dpkg has rewritten it', async () => {
    const statusFile = join(folder, 'status');
    writeFileSync(statusFile, STATUS_TEXT);
    utimesSync(statusFile, 1_000, 1_000);
    const readVersion = createInstalledVersionReader(
      statusFile,
      'tempestas-upgrade',
    );
    expect(await readVersion()).toBe('0.4.0');

    writeFileSync(statusFile, STATUS_TEXT.replace('0.4.0', '0.5.0'));
    utimesSync(statusFile, 1_000, 1_000);
    expect(await readVersion()).toBe('0.4.0');

    utimesSync(statusFile, 2_000, 2_000);
    expect(await readVersion()).toBe('0.5.0');
  });
});

describe('describeUpgradeUnit', () => {
  it.each(['0.4.0', '0.3.0', '0.4.0+3.gec887cd'])(
    'knows %s predates release requests',
    (version) => {
      expect(describeUpgradeUnit(version).predatesReleaseRequests).toBe(true);
    },
  );

  it.each(['0.5.0~rc.1', '0.5.0~rc.2', '0.5.0', '0.5.0~rc.2+4.g28e5576'])(
    'knows %s takes them',
    (version) => {
      expect(describeUpgradeUnit(version).predatesReleaseRequests).toBe(false);
    },
  );

  it('never says a unit it could not read predates them', () => {
    expect(describeUpgradeUnit(null)).toEqual({
      version: null,
      predatesReleaseRequests: false,
    });
  });
});

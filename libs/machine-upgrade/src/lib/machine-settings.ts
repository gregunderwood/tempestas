const APT_SOURCE_SETTING = 'TEMPESTAS_APT_SOURCE_FILE';
const ARCHIVE_KEYRING_SETTING = 'TEMPESTAS_ARCHIVE_KEYRING';
const UPGRADE_STATUS_SETTING = 'TEMPESTAS_UPGRADE_STATUS_FILE';
const UPGRADE_REQUESTS_SETTING = 'TEMPESTAS_UPGRADE_REQUESTS';
const SYNC_REQUESTS_SETTING = 'TEMPESTAS_MIRROR_SYNC_REQUESTS';
const UNIT_LINKS_SETTING = 'TEMPESTAS_SYSTEMD_UNIT_LINKS';
const ARCHITECTURE_SETTING = 'TEMPESTAS_PACKAGE_ARCHITECTURE';
const DPKG_STATUS_SETTING = 'TEMPESTAS_DPKG_STATUS_FILE';
// Read only from a checkout, which has no product-version file, so a packaged app never takes it.
const STAND_IN_RUNNING_RELEASE_SETTING = 'TEMPESTAS_STAND_IN_RUNNING_RELEASE';

const DEFAULT_APT_SOURCE = '/etc/apt/sources.list.d/tempestas.sources';
const DEFAULT_ARCHIVE_KEYRING =
  '/usr/share/keyrings/tempestas-archive-keyring.gpg';
const DEFAULT_UPGRADE_STATUS = '/var/lib/tempestas-upgrade/status.json';
const DEFAULT_UPGRADE_REQUESTS = '/var/lib/tempestas-upgrade/requests';
const DEFAULT_SYNC_REQUESTS = '/var/lib/tempestas-mirror-sync/requests';
const DEFAULT_UNIT_LINKS = '/etc/systemd/system';
const DEFAULT_DPKG_STATUS = '/var/lib/dpkg/status';

// Node's names for the CPUs tempestas is packaged for, in dpkg's words.
const DEBIAN_ARCHITECTURES: Readonly<Record<string, string>> = {
  arm64: 'arm64',
  x64: 'amd64',
  arm: 'armhf',
};

export type MachineSettingReader = (name: string) => string | undefined;

/** Where a machine keeps what an app's release status reads; each can be moved for a stand-in. */
export class MachineSettings {
  readonly aptSourceFile: string;
  readonly archiveKeyring: string;
  readonly upgradeStatusFile: string;
  readonly upgradeRequestFolder: string;
  readonly syncRequestFolder: string;
  readonly unitLinksFolder: string;
  readonly architecture: string;
  readonly dpkgStatusFile: string;
  readonly runningVersion: string | null;

  constructor(
    readSetting: MachineSettingReader,
    productVersion: string | null,
  ) {
    this.aptSourceFile = readSetting(APT_SOURCE_SETTING) ?? DEFAULT_APT_SOURCE;
    this.archiveKeyring =
      readSetting(ARCHIVE_KEYRING_SETTING) ?? DEFAULT_ARCHIVE_KEYRING;
    this.upgradeStatusFile =
      readSetting(UPGRADE_STATUS_SETTING) ?? DEFAULT_UPGRADE_STATUS;
    this.upgradeRequestFolder =
      readSetting(UPGRADE_REQUESTS_SETTING) ?? DEFAULT_UPGRADE_REQUESTS;
    this.syncRequestFolder =
      readSetting(SYNC_REQUESTS_SETTING) ?? DEFAULT_SYNC_REQUESTS;
    this.unitLinksFolder =
      readSetting(UNIT_LINKS_SETTING) ?? DEFAULT_UNIT_LINKS;
    this.architecture =
      readSetting(ARCHITECTURE_SETTING) ??
      DEBIAN_ARCHITECTURES[process.arch] ??
      process.arch;
    this.dpkgStatusFile =
      readSetting(DPKG_STATUS_SETTING) ?? DEFAULT_DPKG_STATUS;
    this.runningVersion =
      productVersion ?? readSetting(STAND_IN_RUNNING_RELEASE_SETTING) ?? null;
  }
}

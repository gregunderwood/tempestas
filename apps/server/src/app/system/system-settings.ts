import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PRODUCT_VERSION_FILE, readReleaseFile } from '../common/release-files';

const APT_SOURCE_SETTING = 'TEMPESTAS_APT_SOURCE_FILE';
const ARCHIVE_KEYRING_SETTING = 'TEMPESTAS_ARCHIVE_KEYRING';
const UPGRADE_STATUS_SETTING = 'TEMPESTAS_UPGRADE_STATUS_FILE';
const UPGRADE_REQUESTS_SETTING = 'TEMPESTAS_UPGRADE_REQUESTS';
const SYNC_REQUESTS_SETTING = 'TEMPESTAS_MIRROR_SYNC_REQUESTS';
const UNIT_LINKS_SETTING = 'TEMPESTAS_SYSTEMD_UNIT_LINKS';
const ARCHITECTURE_SETTING = 'TEMPESTAS_PACKAGE_ARCHITECTURE';
const DPKG_STATUS_SETTING = 'TEMPESTAS_DPKG_STATUS_FILE';
// Read only from a checkout, which has no product-version file, so a packaged server never takes it.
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

/** Where this box keeps what its release status reads; each can be moved for a stand-in. */
@Injectable()
export class SystemSettings {
  readonly aptSourceFile: string;
  readonly archiveKeyring: string;
  readonly upgradeStatusFile: string;
  readonly upgradeRequestFolder: string;
  readonly syncRequestFolder: string;
  readonly unitLinksFolder: string;
  readonly architecture: string;
  readonly dpkgStatusFile: string;
  readonly runningVersion: string | null;

  constructor(config: ConfigService) {
    this.aptSourceFile = config.get<string>(
      APT_SOURCE_SETTING,
      DEFAULT_APT_SOURCE,
    );
    this.archiveKeyring = config.get<string>(
      ARCHIVE_KEYRING_SETTING,
      DEFAULT_ARCHIVE_KEYRING,
    );
    this.upgradeStatusFile = config.get<string>(
      UPGRADE_STATUS_SETTING,
      DEFAULT_UPGRADE_STATUS,
    );
    this.upgradeRequestFolder = config.get<string>(
      UPGRADE_REQUESTS_SETTING,
      DEFAULT_UPGRADE_REQUESTS,
    );
    this.syncRequestFolder = config.get<string>(
      SYNC_REQUESTS_SETTING,
      DEFAULT_SYNC_REQUESTS,
    );
    this.unitLinksFolder = config.get<string>(
      UNIT_LINKS_SETTING,
      DEFAULT_UNIT_LINKS,
    );
    this.architecture = config.get<string>(
      ARCHITECTURE_SETTING,
      DEBIAN_ARCHITECTURES[process.arch] ?? process.arch,
    );
    this.dpkgStatusFile = config.get<string>(
      DPKG_STATUS_SETTING,
      DEFAULT_DPKG_STATUS,
    );
    this.runningVersion =
      readReleaseFile(PRODUCT_VERSION_FILE) ??
      config.get<string>(STAND_IN_RUNNING_RELEASE_SETTING) ??
      null;
  }
}

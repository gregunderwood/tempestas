import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MachineSettings,
  PRODUCT_VERSION_FILE,
  readReleaseFile,
} from '@tempestas/machine-upgrade';
import { HUB_UPGRADERS, type HubUpgrader } from '@tempestas/domain';
import { LATEST_RELEASE_URL } from '@tempestas/release-source';
import { HubConfigError } from '../config/hub-config';

const UPGRADER_SETTING = 'HUB_UPGRADER';
const LATEST_RELEASE_SETTING = 'HUB_LATEST_RELEASE_URL';
const HOST_REQUESTS_SETTING = 'HUB_RELEASE_REQUESTS';
const HOST_STATUS_SETTING = 'HUB_RELEASE_STATUS_FILE';
const LOCAL_CONTROLLER_SETTING = 'HUB_LOCAL_CONTROLLER_URL';

const DEFAULT_UPGRADER: HubUpgrader = 'tempestas-upgrade';
const DEFAULT_HOST_REQUESTS = '/run/nuwa/release-request';
const DEFAULT_HOST_STATUS = '/run/nuwa/release-status/status.json';
const DEFAULT_LOCAL_CONTROLLER = 'http://127.0.0.1:7000';

// Beside hub/ in the package; absent when run from a checkout.
const RELEASE_DIRECTORY = join(__dirname, '..');

/** Where this hub reads its releases and leaves its upgrade requests, on a machine or on a container host. */
@Injectable()
export class HubSystemSettings extends MachineSettings {
  readonly upgrader: HubUpgrader;
  readonly latestReleaseUrl: string;
  readonly hostRequestFolder: string;
  readonly hostStatusFile: string;
  readonly localControllerUrl: string;

  constructor(config: ConfigService) {
    super(
      (name) => config.get<string>(name),
      readReleaseFile(RELEASE_DIRECTORY, PRODUCT_VERSION_FILE),
    );
    this.upgrader = readUpgrader(config.get<string>(UPGRADER_SETTING));
    this.latestReleaseUrl =
      config.get<string>(LATEST_RELEASE_SETTING) ?? LATEST_RELEASE_URL;
    this.hostRequestFolder =
      config.get<string>(HOST_REQUESTS_SETTING) ?? DEFAULT_HOST_REQUESTS;
    this.hostStatusFile =
      config.get<string>(HOST_STATUS_SETTING) ?? DEFAULT_HOST_STATUS;
    this.localControllerUrl =
      config.get<string>(LOCAL_CONTROLLER_SETTING) ?? DEFAULT_LOCAL_CONTROLLER;
  }
}

function readUpgrader(value: string | undefined): HubUpgrader {
  const named = value?.trim();
  if (!named) {
    return DEFAULT_UPGRADER;
  }
  const upgrader = HUB_UPGRADERS.find((known) => known === named);
  if (!upgrader) {
    throw new HubConfigError(
      `${UPGRADER_SETTING} must be ${HUB_UPGRADERS.join(' or ')}, not ${named}`,
    );
  }
  return upgrader;
}

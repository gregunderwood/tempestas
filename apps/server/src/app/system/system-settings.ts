import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MachineSettings } from '@tempestas/machine-upgrade';
import { PRODUCT_VERSION_FILE, readReleaseFile } from '../common/release-files';

@Injectable()
export class SystemSettings extends MachineSettings {
  constructor(config: ConfigService) {
    super(
      (name) => config.get<string>(name),
      readReleaseFile(PRODUCT_VERSION_FILE),
    );
  }
}

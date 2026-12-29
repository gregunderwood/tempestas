import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BoxSettings } from '@tempestas/box-upgrade';
import { PRODUCT_VERSION_FILE, readReleaseFile } from '../common/release-files';

@Injectable()
export class SystemSettings extends BoxSettings {
  constructor(config: ConfigService) {
    super(
      (name) => config.get<string>(name),
      readReleaseFile(PRODUCT_VERSION_FILE),
    );
  }
}

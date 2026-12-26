import { Module } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readReleaseSource, verifyWithGpgv } from '@tempestas/release-source';
import {
  UPGRADE_UNIT_PACKAGE,
  readReleaseRequestLine,
} from '@tempestas/system-upgrade';
import { SystemClock } from '../common/clock';
import { DevicesModule } from '../devices/devices.module';
import {
  createInstalledVersionReader,
  type InstalledVersionReader,
} from './dpkg-status';
import { SyncNowService } from './sync-now.service';
import { SystemController } from './system.controller';
import { SystemSettings } from './system-settings';
import {
  PENDING_UPGRADE_READER,
  SYSTEM_CLOCK,
  RELEASE_SOURCE_READER,
  SystemStatusService,
  UPGRADE_OUTCOME_READER,
  UPGRADE_UNIT_READER,
  type PendingUpgradeReader,
  type ReleaseSourceReader,
  type UpgradeOutcomeReader,
} from './system-status.service';
import { parseUpgradeOutcome } from './upgrade-outcome';
import {
  UPGRADE_REQUEST_FILE,
  UpgradeRequestService,
} from './upgrade-request.service';

// The mirror and the upgrade unit keep real time, whatever clock a virtual environment's rules run on.
@Module({
  imports: [DevicesModule],
  controllers: [SystemController],
  providers: [
    SystemSettings,
    SystemStatusService,
    SyncNowService,
    UpgradeRequestService,
    { provide: SYSTEM_CLOCK, useClass: SystemClock },
    {
      provide: RELEASE_SOURCE_READER,
      inject: [SystemSettings],
      useFactory:
        (settings: SystemSettings): ReleaseSourceReader =>
        () =>
          readReleaseSource({
            sourceFile: settings.aptSourceFile,
            architecture: settings.architecture,
            verifySignature: verifyWithGpgv(settings.archiveKeyring),
          }),
    },
    {
      provide: UPGRADE_OUTCOME_READER,
      inject: [SystemSettings],
      useFactory:
        (settings: SystemSettings): UpgradeOutcomeReader =>
        async () =>
          parseUpgradeOutcome(
            await readFile(settings.upgradeStatusFile, 'utf8'),
          ),
    },
    {
      provide: PENDING_UPGRADE_READER,
      inject: [SystemSettings],
      useFactory:
        (settings: SystemSettings): PendingUpgradeReader =>
        async () =>
          readReleaseRequestLine(
            await readFile(
              join(settings.upgradeRequestFolder, UPGRADE_REQUEST_FILE),
              'utf8',
            ),
          ),
    },
    {
      provide: UPGRADE_UNIT_READER,
      inject: [SystemSettings],
      useFactory: (settings: SystemSettings): InstalledVersionReader =>
        createInstalledVersionReader(
          settings.dpkgStatusFile,
          UPGRADE_UNIT_PACKAGE,
        ),
    },
  ],
  exports: [SystemStatusService],
})
export class SystemModule {}

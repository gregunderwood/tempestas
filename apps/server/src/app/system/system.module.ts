import { Module } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import {
  createInstalledVersionReader,
  parseUpgradeOutcome,
  readWaitingUpgrade,
  type InstalledVersionReader,
  type PendingUpgradeReader,
  type ReleaseSourceReader,
  type UpgradeOutcomeReader,
} from '@tempestas/machine-upgrade';
import { readReleaseSource, verifyWithGpgv } from '@tempestas/release-source';
import { UPGRADE_UNIT_PACKAGE } from '@tempestas/system-upgrade';
import { SystemClock } from '../common/clock';
import { DevicesModule } from '../devices/devices.module';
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
} from './system-status.service';
import { UpgradeRequestService } from './upgrade-request.service';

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
        () =>
          readWaitingUpgrade(settings.upgradeRequestFolder),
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

import { Module } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { readReleaseSource, verifyWithGpgv } from '@tempestas/release-source';
import { SystemClock } from '../common/clock';
import { SyncNowService } from './sync-now.service';
import { SystemController } from './system.controller';
import { SystemSettings } from './system-settings';
import {
  SYSTEM_CLOCK,
  RELEASE_SOURCE_READER,
  SystemStatusService,
  UPGRADE_OUTCOME_READER,
  type ReleaseSourceReader,
  type UpgradeOutcomeReader,
} from './system-status.service';
import { parseUpgradeOutcome } from './upgrade-outcome';

// The mirror and the upgrade unit keep real time, whatever clock a virtual environment's rules run on.
@Module({
  controllers: [SystemController],
  providers: [
    SystemSettings,
    SystemStatusService,
    SyncNowService,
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
  ],
  exports: [SystemStatusService],
})
export class SystemModule {}

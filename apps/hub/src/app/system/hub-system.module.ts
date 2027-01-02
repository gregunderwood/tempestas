import { Module } from '@nestjs/common';
import type { HubUpgrader } from '@tempestas/domain';
import { AuthModule } from '../auth/auth.module';
import { SitesModule } from '../sites/sites.module';
import { MachineUpgradePath } from './machine-upgrade-path';
import { HubSystemController } from './hub-system.controller';
import { HubSystemService } from './hub-system.service';
import { HubSystemSettings } from './hub-system-settings';
import { NuwaUpgradePath } from './nuwa-upgrade-path';
import { UpgradePath } from './upgrade-path';

const UPGRADE_PATHS: Readonly<
  Record<HubUpgrader, new (settings: HubSystemSettings) => UpgradePath>
> = {
  'tempestas-upgrade': MachineUpgradePath,
  nuwa: NuwaUpgradePath,
};

@Module({
  imports: [AuthModule, SitesModule],
  controllers: [HubSystemController],
  providers: [
    HubSystemSettings,
    HubSystemService,
    {
      provide: UpgradePath,
      inject: [HubSystemSettings],
      useFactory: (settings: HubSystemSettings): UpgradePath =>
        new UPGRADE_PATHS[settings.upgrader](settings),
    },
  ],
})
export class HubSystemModule {}

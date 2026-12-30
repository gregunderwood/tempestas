import { Global, Module } from '@nestjs/common';
import { Clock } from './clock';
import { DivergenceLog } from './divergence-log';
import { environmentClockProvider } from './environment-clock';
import { EnvironmentSetting } from './environment-setting';
import { FollowedLeader } from './followed-leader';

// Global so devices and health share one DivergenceLog, and every module reads the one clock its environment follows.
@Global()
@Module({
  providers: [
    DivergenceLog,
    EnvironmentSetting,
    FollowedLeader,
    environmentClockProvider,
  ],
  exports: [DivergenceLog, EnvironmentSetting, FollowedLeader, Clock],
})
export class CommonModule {}

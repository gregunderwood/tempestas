import { Global, Module } from '@nestjs/common';
import { Clock } from './clock';
import { DivergenceLog } from './divergence-log';
import { environmentClockProvider } from './environment-clock';
import { EnvironmentSetting } from './environment-setting';
import { FollowedLeader } from './followed-leader';
import { RulesTurn } from './rules-turn';

// Global so devices and health share one DivergenceLog, zones and rules one RulesTurn, and every module reads the one clock its environment follows.
@Global()
@Module({
  providers: [
    DivergenceLog,
    EnvironmentSetting,
    FollowedLeader,
    RulesTurn,
    environmentClockProvider,
  ],
  exports: [
    DivergenceLog,
    EnvironmentSetting,
    FollowedLeader,
    RulesTurn,
    Clock,
  ],
})
export class CommonModule {}

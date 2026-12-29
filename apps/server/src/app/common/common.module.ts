import { Global, Module } from '@nestjs/common';
import { Clock } from './clock';
import { DivergenceLog } from './divergence-log';
import { environmentClockProvider } from './environment-clock';
import { EnvironmentSetting } from './environment-setting';
import { RulesTurn } from './rules-turn';

// Global so devices and health share one DivergenceLog, zones and rules one RulesTurn, and every module reads the one clock its environment follows.
@Global()
@Module({
  providers: [
    DivergenceLog,
    EnvironmentSetting,
    RulesTurn,
    environmentClockProvider,
  ],
  exports: [DivergenceLog, EnvironmentSetting, RulesTurn, Clock],
})
export class CommonModule {}

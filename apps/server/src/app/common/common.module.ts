import { Global, Module } from '@nestjs/common';
import { Clock } from './clock';
import { DivergenceLog } from './divergence-log';
import { environmentClockProvider } from './environment-clock';
import { EnvironmentSetting } from './environment-setting';

// Global so devices and health share one DivergenceLog, and every module reads the one clock its environment follows.
@Global()
@Module({
  providers: [DivergenceLog, EnvironmentSetting, environmentClockProvider],
  exports: [DivergenceLog, EnvironmentSetting, Clock],
})
export class CommonModule {}

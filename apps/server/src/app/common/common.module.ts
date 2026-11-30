import { Global, Module } from '@nestjs/common';
import { DivergenceLog } from './divergence-log';
import { EnvironmentSetting } from './environment-setting';

// Global so devices and health share one DivergenceLog; a second instance would hide the evidence from health.
@Global()
@Module({
  providers: [DivergenceLog, EnvironmentSetting],
  exports: [DivergenceLog, EnvironmentSetting],
})
export class CommonModule {}

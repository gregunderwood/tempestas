import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type HubConfig, readHubConfig } from './hub-config';

export const HUB_CONFIG = Symbol('HUB_CONFIG');

@Global()
@Module({
  providers: [
    {
      provide: HUB_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService): HubConfig =>
        readHubConfig((name) => config.get<string>(name)),
    },
  ],
  exports: [HUB_CONFIG],
})
export class HubConfigModule {}

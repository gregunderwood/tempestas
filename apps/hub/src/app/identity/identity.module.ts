import { Global, Module } from '@nestjs/common';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import { IdentityProvider } from './identity-provider';
import { OidcIdentityProvider } from './oidc-identity-provider';

@Global()
@Module({
  providers: [
    {
      provide: IdentityProvider,
      inject: [HUB_CONFIG],
      useFactory: (config: HubConfig): IdentityProvider =>
        new OidcIdentityProvider(config),
    },
  ],
  exports: [IdentityProvider],
})
export class IdentityModule {}

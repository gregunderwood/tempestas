import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { CommonModule } from './common/common.module';
import { postgresConnectionOptions } from './common/postgres-connection';
import { MILLISECONDS_PER_MINUTE } from './common/time-units';
import { HubConfigModule } from './config/config.module';
import { ENTITIES } from './entities';
import { HealthModule } from './health/health.module';
import { IdentityModule } from './identity/identity.module';
import { PeopleModule } from './people/people.module';
import { SiteProxyModule } from './proxy/site-proxy.module';
import { SitesModule } from './sites/sites.module';
import { TicketsModule } from './tickets/tickets.module';
import { SameOriginGuard } from './auth/same-origin.guard';
import { ENVIRONMENT_FILES } from './common/process-settings';

// The hub faces the internet, so it is tighter than the LAN server's runaway-client limit.
const REQUESTS_PER_MINUTE_LIMIT = { ttl: MILLISECONDS_PER_MINUTE, limit: 120 };

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ENVIRONMENT_FILES,
    }),
    CommonModule,
    HubConfigModule,
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        ...postgresConnectionOptions((name) => config.get<string>(name)),
        logging: config.get<string>('NODE_ENV') === 'development',
        entities: ENTITIES,
      }),
    }),
    ThrottlerModule.forRoot([REQUESTS_PER_MINUTE_LIMIT]),
    IdentityModule,
    PeopleModule,
    AuthModule,
    TicketsModule,
    SitesModule,
    SiteProxyModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: SameOriginGuard },
  ],
})
export class AppModule {}

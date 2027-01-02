import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ServeStaticModule } from '@nestjs/serve-static';
import { TypeOrmModule } from '@nestjs/typeorm';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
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
import { HubSystemModule } from './system/hub-system.module';
import { TicketsModule } from './tickets/tickets.module';
import { SameOriginGuard } from './auth/same-origin.guard';
import { ENVIRONMENT_FILES } from './common/process-settings';
import { TLS_ALLOWED_PATH } from './proxy/tls-allowed.controller';

// Beside hub/ in the package, so a machine needs no web server in front of the hub.
const HUB_WEB_DIRECTORY = join(__dirname, '..', 'hub-web');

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
    HubSystemModule,
    ...serveHubWebWhenPackaged(),
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: SameOriginGuard },
  ],
})
export class AppModule {}

// Only a package carries the built pages; elsewhere hub-web has its own server, and a missing root turns every 404 into a 500.
function serveHubWebWhenPackaged(): DynamicModule[] {
  if (!existsSync(join(HUB_WEB_DIRECTORY, 'index.html'))) {
    return [];
  }
  return [
    ServeStaticModule.forRoot({
      rootPath: HUB_WEB_DIRECTORY,
      exclude: ['/api/{*path}', `/${TLS_ALLOWED_PATH}`],
    }),
  ];
}

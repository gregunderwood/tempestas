import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SitesModule } from '../sites/sites.module';
import { LeaderForwarder } from './leader-forwarder';
import { SiteAccessService } from './site-access.service';
import { SiteConnectionsService } from './site-connections.service';
import { SiteRequestHandler } from './site-request-handler';
import { TlsAllowedController } from './tls-allowed.controller';

@Module({
  imports: [AuthModule, SitesModule],
  controllers: [TlsAllowedController],
  providers: [
    SiteAccessService,
    SiteConnectionsService,
    LeaderForwarder,
    SiteRequestHandler,
  ],
  exports: [SiteRequestHandler, SiteConnectionsService],
})
export class SiteProxyModule {}

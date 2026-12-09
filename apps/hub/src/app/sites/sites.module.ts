import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { PeopleModule } from '../people/people.module';
import { TicketsModule } from '../tickets/tickets.module';
import { GrantsService } from './grants.service';
import { SiteEntity, SiteGrantEntity, SiteGrantEventEntity } from './models';
import { SiteHandOffService } from './site-hand-off.service';
import { SiteTicketsController } from './site-tickets.controller';
import { SitesController } from './sites.controller';
import { SitesService } from './sites.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      SiteEntity,
      SiteGrantEntity,
      SiteGrantEventEntity,
    ]),
    AuthModule,
    PeopleModule,
    TicketsModule,
  ],
  controllers: [SitesController, SiteTicketsController],
  providers: [SitesService, GrantsService, SiteHandOffService],
  exports: [SitesService, GrantsService, SiteHandOffService],
})
export class SitesModule {}

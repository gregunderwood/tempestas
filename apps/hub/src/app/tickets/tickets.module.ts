import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SiteTicketEntity } from './models';
import { SiteTicketsService } from './site-tickets.service';

@Module({
  imports: [TypeOrmModule.forFeature([SiteTicketEntity])],
  providers: [SiteTicketsService],
  exports: [SiteTicketsService],
})
export class TicketsModule {}

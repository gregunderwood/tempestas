import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ZoneEntity } from './models';
import { ZoneRuleChangeStore } from './zone-rule-change-store';
import { ZonesController } from './zones.controller';
import { ZonesService } from './zones.service';

@Module({
  imports: [TypeOrmModule.forFeature([ZoneEntity])],
  controllers: [ZonesController],
  providers: [ZonesService, ZoneRuleChangeStore],
})
export class ZonesModule {}

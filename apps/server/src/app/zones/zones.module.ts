import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DevicesModule } from '../devices/devices.module';
import { DroppedDevices } from './dropped-devices';
import { ZoneEntity } from './models';
import { ZoneRuleChangeStore } from './zone-rule-change-store';
import { ZonesController } from './zones.controller';
import { ZonesService } from './zones.service';

@Module({
  imports: [TypeOrmModule.forFeature([ZoneEntity]), DevicesModule],
  controllers: [ZonesController],
  providers: [ZonesService, ZoneRuleChangeStore, DroppedDevices],
})
export class ZonesModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DevicesModule } from '../devices/devices.module';
import { NodesModule } from '../nodes/nodes.module';
import { SensorReadingEntity } from '../readings/models';
import { QuietSensorsModule } from '../readings/quiet-sensors.module';
import { ZoneEntity } from '../zones/models';
import { StaleSensorPeriodEntity } from './models';
import { RulesController } from './rules.controller';
import { RulesService } from './rules.service';
import { StaleSensorPeriodLog } from './stale-sensor-period-log.service';
import { NoProgressCheck } from './no-progress-check';
import { StuckOnCheck } from './stuck-on-check';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ZoneEntity,
      SensorReadingEntity,
      StaleSensorPeriodEntity,
    ]),
    DevicesModule,
    NodesModule,
    QuietSensorsModule,
  ],
  controllers: [RulesController],
  providers: [
    RulesService,
    StaleSensorPeriodLog,
    StuckOnCheck,
    NoProgressCheck,
  ],
  exports: [RulesService],
})
export class RulesModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Clock, SystemClock } from '../common/clock';
import { DeviceEntity, PinTransitionEntity } from '../devices/models';
import { NodeUpdateEntity } from '../nodes/models';
import { NodesModule } from '../nodes/nodes.module';
import { SensorReadingEntity } from '../readings/models';
import { ReadingsModule } from '../readings/readings.module';
import { StaleSensorPeriodEntity } from '../rules/models';
import { ZoneEntity } from '../zones/models';
import { Co2EnrichmentService } from './co2-enrichment.service';
import { FreezeMarginService } from './freeze-margin.service';
import { NodeHealthService } from './node-health.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { TimeInRangeService } from './time-in-range.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ZoneEntity,
      DeviceEntity,
      PinTransitionEntity,
      SensorReadingEntity,
      NodeUpdateEntity,
      StaleSensorPeriodEntity,
    ]),
    NodesModule,
    ReadingsModule,
  ],
  controllers: [ReportsController],
  providers: [
    ReportsService,
    FreezeMarginService,
    NodeHealthService,
    TimeInRangeService,
    Co2EnrichmentService,
    { provide: Clock, useClass: SystemClock },
  ],
})
export class ReportsModule {}

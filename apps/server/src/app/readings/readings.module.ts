import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CalibrationsModule } from '../calibrations/calibrations.module';
import { NodesModule } from '../nodes/nodes.module';
import { ReadingsController } from './readings.controller';
import { ReadingsIngestService } from './readings-ingest.service';
import { ReadingsService } from './readings.service';
import { RetentionService } from './retention.service';
import { NodeEntity } from '../nodes/models';
import { SensorReadingEntity } from './models';
import { QuietSensorsModule } from './quiet-sensors.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([SensorReadingEntity, NodeEntity]),
    NodesModule,
    QuietSensorsModule,
    CalibrationsModule,
  ],
  controllers: [ReadingsController],
  providers: [ReadingsIngestService, ReadingsService, RetentionService],
  exports: [ReadingsIngestService, ReadingsService],
})
export class ReadingsModule {}

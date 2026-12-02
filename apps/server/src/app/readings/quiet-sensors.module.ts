import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NodeEntity } from '../nodes/models';
import { SensorReadingEntity } from './models';
import { QuietSensors } from './quiet-sensors';

// Its own module, so ingest, the rules and the health check share one memory without importing each other.
@Module({
  imports: [TypeOrmModule.forFeature([SensorReadingEntity, NodeEntity])],
  providers: [QuietSensors],
  exports: [QuietSensors],
})
export class QuietSensorsModule {}

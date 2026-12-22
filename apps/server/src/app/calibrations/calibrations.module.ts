import { Module } from '@nestjs/common';
import { CalibrationOffsets } from './calibration-offsets';
import { CalibrationStore } from './calibration-store';
import { CalibrationsController } from './calibrations.controller';
import { CalibrationsService } from './calibrations.service';

@Module({
  controllers: [CalibrationsController],
  providers: [CalibrationStore, CalibrationOffsets, CalibrationsService],
  exports: [CalibrationOffsets],
})
export class CalibrationsModule {}

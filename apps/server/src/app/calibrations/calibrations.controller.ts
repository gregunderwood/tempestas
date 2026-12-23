import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import type {
  CalibrationChange,
  CalibrationProposal,
  SensorCalibration,
} from '@tempestas/domain';
import { CalibrationsService } from './calibrations.service';
import { CalibrationProposalRequestDto } from './dto/calibration-proposal-request.dto';
import { ConfirmCalibrationsRequestDto } from './dto/confirm-calibrations-request.dto';
import { SetCalibrationRequestDto } from './dto/set-calibration-request.dto';

const SENSOR_CALIBRATION_PATH = 'nodes/:id/calibrations/:sensorId/:metric';

@Controller()
export class CalibrationsController {
  // Named, so the controller spec's transpiler needs no decorator metadata to inject it.
  constructor(
    @Inject(CalibrationsService)
    private readonly calibrations: CalibrationsService,
  ) {}

  @Get('calibrations')
  findAll(): Promise<SensorCalibration[]> {
    return this.calibrations.listCalibrations();
  }

  @Get('calibrations/changes')
  findRecentChanges(): Promise<CalibrationChange[]> {
    return this.calibrations.listRecentChanges();
  }

  // Proposes only: nothing changes until the offsets are confirmed with PUT.
  @Post('calibrations/proposals')
  @HttpCode(200)
  propose(
    @Body() request: CalibrationProposalRequestDto,
  ): Promise<CalibrationProposal> {
    return this.calibrations.propose(request);
  }

  @Put('calibrations')
  confirm(
    @Body() request: ConfirmCalibrationsRequestDto,
  ): Promise<SensorCalibration[]> {
    return this.calibrations.confirm(request);
  }

  @Put(SENSOR_CALIBRATION_PATH)
  setByHand(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('sensorId') sensorId: string,
    @Param('metric') metric: string,
    @Body() request: SetCalibrationRequestDto,
  ): Promise<SensorCalibration> {
    return this.calibrations.setByHand(id, sensorId, metric, request.offset);
  }

  @Delete(SENSOR_CALIBRATION_PATH)
  @HttpCode(204)
  clear(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('sensorId') sensorId: string,
    @Param('metric') metric: string,
  ): Promise<void> {
    return this.calibrations.clear(id, sensorId, metric);
  }
}

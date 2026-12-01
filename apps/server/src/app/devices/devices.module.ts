import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { DeviceEntity, PinTransitionEntity } from './models';
import { NodeEntity } from '../nodes/models';
import { PinTransitionLog } from './pin-transition-log.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([DeviceEntity, NodeEntity, PinTransitionEntity]),
  ],
  controllers: [DevicesController],
  providers: [DevicesService, PinTransitionLog],
  exports: [DevicesService, PinTransitionLog],
})
export class DevicesModule {}

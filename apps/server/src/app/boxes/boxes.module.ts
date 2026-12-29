import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BrokerLoginsModule } from '../broker-logins/broker-logins.module';
import { SystemClock } from '../common/clock';
import { NodeEntity } from '../nodes/models';
import { SystemSettings } from '../system/system-settings';
import { BoxJoinService } from './box-join.service';
import { AddBoxSettings } from './add-box-settings';
import { BoxesController } from './boxes.controller';
import { BoxesService } from './boxes.service';
import { JoinCommandSource } from './join-command-source';
import { JoinedBoxes } from './joined-boxes';
import { WaitingBoxEntity } from './models';
import { WaitingBoxes } from './waiting-boxes';
import { WaitingBoxStore } from './waiting-box-store';

// A join code keeps real time, whatever clock a virtual environment's rules run on.
@Module({
  imports: [
    BrokerLoginsModule,
    TypeOrmModule.forFeature([WaitingBoxEntity, NodeEntity]),
  ],
  controllers: [BoxesController],
  providers: [
    SystemClock,
    SystemSettings,
    AddBoxSettings,
    WaitingBoxStore,
    WaitingBoxes,
    JoinCommandSource,
    BoxesService,
    BoxJoinService,
    JoinedBoxes,
  ],
  exports: [JoinedBoxes],
})
export class BoxesModule {}

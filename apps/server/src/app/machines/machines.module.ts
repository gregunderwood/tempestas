import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BrokerLoginsModule } from '../broker-logins/broker-logins.module';
import { SystemClock } from '../common/clock';
import { NodeEntity } from '../nodes/models';
import { SystemSettings } from '../system/system-settings';
import { MachineJoinController } from './machine-join.controller';
import { MachineJoinService } from './machine-join.service';
import { AddMachineSettings } from './add-machine-settings';
import { MachinesController } from './machines.controller';
import { MachinesService } from './machines.service';
import { JoinCommandSource } from './join-command-source';
import { JoinedMachines } from './joined-machines';
import { WaitingMachineEntity } from './models';
import { WaitingMachines } from './waiting-machines';
import { WaitingMachineStore } from './waiting-machine-store';

// A join code keeps real time, whatever clock a virtual environment's rules run on.
@Module({
  imports: [
    BrokerLoginsModule,
    TypeOrmModule.forFeature([WaitingMachineEntity, NodeEntity]),
  ],
  controllers: [MachinesController, MachineJoinController],
  providers: [
    SystemClock,
    SystemSettings,
    AddMachineSettings,
    WaitingMachineStore,
    WaitingMachines,
    JoinCommandSource,
    MachinesService,
    MachineJoinService,
    JoinedMachines,
  ],
  exports: [JoinedMachines],
})
export class MachinesModule {}

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentReleasesModule } from '../agent-releases/agent-releases.module';
import { BoxesModule } from '../boxes/boxes.module';
import { DeviceEntity } from '../devices/models';
import { SensorReadingEntity } from '../readings/models';
import { ZoneEntity } from '../zones/models';
import { NodesController } from './nodes.controller';
import { NodesService } from './nodes.service';
import {
  NodeConfigurationEntity,
  NodeEntity,
  NodeRebootEntity,
  NodeUpdateEntity,
} from './models';
import { NodeUpdatesService } from './node-updates.service';
import { NodeConfigurationsService } from './node-configurations.service';
import { NodeRebootsService } from './node-reboots.service';
import { ZoneDepartureGuard } from './zone-departure-guard';
import { DevicesModule } from '../devices/devices.module';

@Module({
  imports: [
    AgentReleasesModule,
    BoxesModule,
    DevicesModule,
    TypeOrmModule.forFeature([
      NodeEntity,
      NodeUpdateEntity,
      NodeConfigurationEntity,
      NodeRebootEntity,
      DeviceEntity,
      SensorReadingEntity,
      ZoneEntity,
    ]),
  ],
  controllers: [NodesController],
  providers: [
    NodesService,
    NodeUpdatesService,
    NodeConfigurationsService,
    NodeRebootsService,
    ZoneDepartureGuard,
  ],
  exports: [NodesService],
})
export class NodesModule {}

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import type { Node, NodeConfigurationSend } from '@tempestas/domain';
import { NodesService } from './nodes.service';
import { NodeUpdatesService } from './node-updates.service';
import { NodeConfigurationsService } from './node-configurations.service';
import { NodeRebootsService } from './node-reboots.service';
import { NodeConfigurationRequestDto } from './dto/node-configuration-request.dto';
import { AdmitNodeDto } from './dto/admit-node.dto';
import { UpdateNodeDto } from './dto/update-node.dto';
import { NodeUpdateRequestDto } from './dto/node-update-request.dto';
import { NodeRebootRequestDto } from './dto/node-reboot-request.dto';

// No POST: a node exists by announcing itself on MQTT, and the only thing a human does is admit it.
@Controller('nodes')
export class NodesController {
  constructor(
    private readonly nodes: NodesService,
    private readonly nodeUpdates: NodeUpdatesService,
    private readonly nodeConfigurations: NodeConfigurationsService,
    private readonly nodeReboots: NodeRebootsService,
  ) {}

  @Get()
  findAll(): Promise<Node[]> {
    return this.nodes.findAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<Node> {
    return this.nodes.findOne(id);
  }

  @Put(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() changes: UpdateNodeDto,
  ): Promise<Node> {
    return this.nodes.update(id, changes);
  }

  @Post(':id/admit')
  @HttpCode(200)
  admit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() admission: AdmitNodeDto,
  ): Promise<Node> {
    return this.nodes.admit(id, admission);
  }

  @Post(':id/disable')
  @HttpCode(200)
  disable(@Param('id', ParseUUIDPipe) id: string): Promise<Node> {
    return this.nodes.disable(id);
  }

  @Post(':id/update')
  @HttpCode(202)
  async startUpdate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() request: NodeUpdateRequestDto,
  ): Promise<Node> {
    await this.nodeUpdates.updateToOffered(id, request.version);
    return this.nodes.findOne(id);
  }

  @Post(':id/roll-back')
  @HttpCode(202)
  async rollBack(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() request: NodeUpdateRequestDto,
  ): Promise<Node> {
    await this.nodeUpdates.rollBack(id, request.version);
    return this.nodes.findOne(id);
  }

  @Post(':id/configuration')
  @HttpCode(202)
  async sendConfiguration(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() confirmed: NodeConfigurationRequestDto,
  ): Promise<Node> {
    await this.nodeConfigurations.send(id, confirmed);
    return this.nodes.findOne(id);
  }

  @Post(':id/reboot')
  @HttpCode(202)
  async reboot(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() shown: NodeRebootRequestDto,
  ): Promise<Node> {
    await this.nodeReboots.order(id, shown.hostBootId);
    return this.nodes.findOne(id);
  }

  @Get(':id/configurations')
  findConfigurations(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<NodeConfigurationSend[]> {
    return this.nodeConfigurations.findHistory(id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.nodes.remove(id);
  }
}

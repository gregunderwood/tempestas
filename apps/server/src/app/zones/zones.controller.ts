import {
  Body,
  Controller,
  Get,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import type {
  AppliedRuleTemplate,
  NewZoneDefaults,
  RuleTemplate,
  Zone,
  ZoneRuleChange,
} from '@tempestas/domain';
import { ApplyRuleTemplateDto } from './dto/apply-rule-template.dto';
import { CreateZoneDto } from './dto/create-zone.dto';
import { describeRequestSource } from './request-source';
import { ZonesService } from './zones.service';

// A zone's rules drive heaters, so they change only to a reviewed template, never to rules sent from a browser.
@Controller('zones')
export class ZonesController {
  constructor(private readonly zones: ZonesService) {}

  @Get()
  findAll(): Promise<Zone[]> {
    return this.zones.findAll();
  }

  @Get('defaults')
  findNewZoneDefaults(): NewZoneDefaults {
    return this.zones.findNewZoneDefaults();
  }

  @Get('templates')
  listRuleTemplates(): RuleTemplate[] {
    return this.zones.listRuleTemplates();
  }

  @Post()
  create(@Body() request: CreateZoneDto): Promise<Zone> {
    return this.zones.create(request);
  }

  @Post(':id/template')
  applyRuleTemplate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() request: ApplyRuleTemplateDto,
    @Ip() address: string,
  ): Promise<AppliedRuleTemplate> {
    return this.zones.applyRuleTemplate(
      id,
      request.template,
      describeRequestSource(address),
    );
  }

  @Get(':id/rule-changes')
  findRuleChanges(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ZoneRuleChange[]> {
    return this.zones.findRuleChanges(id);
  }
}

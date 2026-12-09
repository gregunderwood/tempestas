import { Body, Controller, Get, Post } from '@nestjs/common';
import type { NewZoneDefaults, Zone } from '@tempestas/domain';
import { CreateZoneDto } from './dto/create-zone.dto';
import { ZonesService } from './zones.service';

// A zone can be created with every rule off, but its rules drive heaters and change only through reviewed SQL.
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

  @Post()
  create(@Body() request: CreateZoneDto): Promise<Zone> {
    return this.zones.create(request);
  }
}

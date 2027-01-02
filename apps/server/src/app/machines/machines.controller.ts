import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import type {
  AddedMachine,
  MachineKindOffer,
  WaitingMachine,
} from '@tempestas/domain';
import { MachinesService } from './machines.service';
import { AddMachineDto } from './dto/add-machine.dto';

@Controller('machines')
export class MachinesController {
  // Named, so the HTTP test can build it: vitest emits no decorator metadata.
  constructor(
    @Inject(MachinesService) private readonly machines: MachinesService,
  ) {}

  @Get()
  listWaiting(): Promise<WaitingMachine[]> {
    return this.machines.list();
  }

  @Get('kinds')
  listKinds(): Promise<MachineKindOffer[]> {
    return this.machines.listKinds();
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  add(@Body() machine: AddMachineDto): Promise<AddedMachine> {
    return this.machines.add(machine);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  cancel(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.machines.cancel(id);
  }
}

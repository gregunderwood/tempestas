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
import { Throttle } from '@nestjs/throttler';
import type {
  AddedBox,
  BoxKindOffer,
  JoinedBoxLogin,
  WaitingBox,
} from '@tempestas/domain';
import { BoxJoinService } from './box-join.service';
import { BoxesService } from './boxes.service';
import { AddBoxDto } from './dto/add-box.dto';
import { JoinBoxDto } from './dto/join-box.dto';

// Far more than anyone pastes, and far too few to search for a code.
const JOIN_ATTEMPT_LIMIT = { default: { ttl: 60_000, limit: 10 } };

@Controller('boxes')
export class BoxesController {
  // Named, so the HTTP test can build it: vitest emits no decorator metadata.
  constructor(
    @Inject(BoxesService) private readonly boxes: BoxesService,
    @Inject(BoxJoinService) private readonly boxJoins: BoxJoinService,
  ) {}

  @Get()
  listWaiting(): Promise<WaitingBox[]> {
    return this.boxes.list();
  }

  @Get('kinds')
  listKinds(): Promise<BoxKindOffer[]> {
    return this.boxes.listKinds();
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  add(@Body() box: AddBoxDto): Promise<AddedBox> {
    return this.boxes.add(box);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  cancel(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.boxes.cancel(id);
  }

  @Post('join')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Throttle(JOIN_ATTEMPT_LIMIT)
  join(@Body() request: JoinBoxDto): Promise<JoinedBoxLogin> {
    return this.boxJoins.join(request.code);
  }
}

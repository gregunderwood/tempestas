import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import type { HubSessionSummary } from '@tempestas/domain';
import { OwnerGuard } from './owner.guard';
import { SessionsService } from './sessions.service';
import { SignedInGuard } from './signed-in.guard';

@Controller('sessions')
@UseGuards(SignedInGuard, OwnerGuard)
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Get()
  list(): Promise<HubSessionSummary[]> {
    return this.sessions.listLive();
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  revoke(@Param('id', ParseUUIDPipe) sessionId: string): Promise<void> {
    return this.sessions.revoke(sessionId);
  }
}

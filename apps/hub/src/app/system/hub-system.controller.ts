import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type {
  HubSystemStatus,
  SyncNowAccepted,
  UpgradeAccepted,
} from '@tempestas/domain';
import { OwnerGuard } from '../auth/owner.guard';
import { SignedInGuard } from '../auth/signed-in.guard';
import { UpgradeHubDto } from './dto/upgrade-hub.dto';
import { HubSystemService } from './hub-system.service';
import { RequestRefusalFilter } from './request-refusal.filter';

@Controller('system')
@UseGuards(SignedInGuard, OwnerGuard)
@UseFilters(RequestRefusalFilter)
export class HubSystemController {
  constructor(private readonly system: HubSystemService) {}

  @Get('release')
  findStatus(): HubSystemStatus {
    return this.system.findStatus();
  }

  // Accepted, not done: the machine's upgrade unit or the hub's host installs, restarts this hub, and writes the outcome.
  @Post('upgrade')
  @HttpCode(HttpStatus.ACCEPTED)
  requestUpgrade(@Body() request: UpgradeHubDto): Promise<UpgradeAccepted> {
    return this.system.requestUpgrade(request.release);
  }

  // Answers once every site has been read, or at once when they only just were.
  @Post('check-sites')
  @HttpCode(HttpStatus.ACCEPTED)
  checkSites(): Promise<void> {
    return this.system.checkSites();
  }

  @Post('sync-now')
  @HttpCode(HttpStatus.ACCEPTED)
  requestSyncNow(): SyncNowAccepted {
    return this.system.requestSyncNow();
  }
}

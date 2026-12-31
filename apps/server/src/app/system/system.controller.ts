import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
} from '@nestjs/common';
import type { SyncNowAccepted, UpgradeAccepted } from '@tempestas/domain';
import { ChangesOnlyThisController } from '../common/leader-only.guard';
import { UpgradeRequestDto } from './dto/upgrade-request.dto';
import { SyncNowService } from './sync-now.service';
import { UpgradeRequestService } from './upgrade-request.service';

@Controller('system')
export class SystemController {
  // Named, so the HTTP test can build it: vitest emits no decorator metadata.
  constructor(
    @Inject(SyncNowService) private readonly syncNow: SyncNowService,
    @Inject(UpgradeRequestService)
    private readonly upgradeRequests: UpgradeRequestService,
  ) {}

  // Accepted, not done: the mirror's root unit takes the request and runs the sync on its own time.
  @Post('sync-now')
  @ChangesOnlyThisController()
  @HttpCode(HttpStatus.ACCEPTED)
  requestSyncNow(): SyncNowAccepted {
    return this.syncNow.requestSync();
  }

  // Accepted, not done: the root upgrade unit installs, restarts this server, and writes the outcome.
  @Post('upgrade')
  @ChangesOnlyThisController()
  @HttpCode(HttpStatus.ACCEPTED)
  requestUpgrade(@Body() request: UpgradeRequestDto): Promise<UpgradeAccepted> {
    return this.upgradeRequests.requestUpgrade(
      request.release,
      request.shouldUpgradeUnitFirst ?? false,
    );
  }
}

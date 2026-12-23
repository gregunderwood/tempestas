import { Controller, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import type { SyncNowAccepted } from '@tempestas/domain';
import { SyncNowService } from './sync-now.service';

@Controller('system')
export class SystemController {
  // Named, so the HTTP test can build it: vitest emits no decorator metadata.
  constructor(
    @Inject(SyncNowService) private readonly syncNow: SyncNowService,
  ) {}

  // Accepted, not done: the mirror's root unit takes the request and runs the sync on its own time.
  @Post('sync-now')
  @HttpCode(HttpStatus.ACCEPTED)
  requestSyncNow(): SyncNowAccepted {
    return this.syncNow.requestSync();
  }
}

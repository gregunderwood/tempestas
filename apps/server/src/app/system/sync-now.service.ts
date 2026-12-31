import { Inject, Injectable } from '@nestjs/common';
import { requestMirrorSync } from '@tempestas/machine-upgrade';
import type { SyncNowAccepted } from '@tempestas/domain';
import { Clock } from '../common/clock';
import { SERVER_APP, answerRefusal } from './request-refusals';
import { SystemSettings } from './system-settings';
import { SYSTEM_CLOCK, SystemStatusService } from './system-status.service';

/** Leaves the request the mirror's root unit takes; the server starts nothing itself. */
@Injectable()
export class SyncNowService {
  constructor(
    private readonly settings: SystemSettings,
    private readonly systemStatus: SystemStatusService,
    @Inject(SYSTEM_CLOCK) private readonly clock: Clock,
  ) {}

  requestSync(): SyncNowAccepted {
    const requestedAt = this.clock.now();
    answerRefusal(() => requestMirrorSync(this.settings, SERVER_APP));
    this.systemStatus.noteSyncRequested(requestedAt);
    return { requestedAt: requestedAt.toISOString() };
  }
}

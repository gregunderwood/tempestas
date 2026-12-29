import {
  HttpClient,
  HttpErrorResponse,
  HttpStatusCode,
} from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  HUB_LIVE_EVENTS,
  type HubSystemStatus,
  type SyncNowAccepted,
  type UpgradeAccepted,
} from '@tempestas/domain';
import { firstValueFrom, type Observable } from 'rxjs';
import { HubAuthService } from './hub-auth.service';
import { HubLiveService, type LiveFeedEvent } from './hub-live.service';

/** What this hub runs and can move to; the hub answers its owner only. */
@Injectable({ providedIn: 'root' })
export class HubSystemService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(HubAuthService);
  private readonly live = inject(HubLiveService);

  watchStatus(): Observable<LiveFeedEvent<HubSystemStatus>> {
    return this.live.watch<HubSystemStatus>(HUB_LIVE_EVENTS.system);
  }

  requestUpgrade(release: string): Promise<UpgradeAccepted> {
    return this.post<UpgradeAccepted>('/api/system/upgrade', { release });
  }

  requestSyncNow(): Promise<SyncNowAccepted> {
    return this.post<SyncNowAccepted>('/api/system/sync-now', {});
  }

  /** Settles once the hub has read every site; what it found comes over the feed. */
  requestSiteCheck(): Promise<void> {
    return this.post<void>('/api/system/check-sites', {});
  }

  // The page stays open for longer than an access cookie lasts, so a press after that renews the session and asks once more.
  private async post<Accepted>(path: string, body: object): Promise<Accepted> {
    const ask = () => firstValueFrom(this.http.post<Accepted>(path, body));
    try {
      return await ask();
    } catch (error) {
      if (isSignedOut(error) && (await this.auth.renewSession())) {
        return ask();
      }
      throw error;
    }
  }
}

function isSignedOut(error: unknown): boolean {
  return (
    error instanceof HttpErrorResponse &&
    error.status === HttpStatusCode.Unauthorized
  );
}

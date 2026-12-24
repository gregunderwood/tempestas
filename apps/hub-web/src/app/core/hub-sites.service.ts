import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import {
  type ApiError,
  type GrantSiteAccessPayload,
  HUB_LIVE_EVENTS,
  HUB_LIVE_SOCKET_PATH,
  type HubPerson,
  type HubSite,
  type HubSiteAccess,
  type HubSiteGrant,
  type HubSiteTicket,
} from '@tempestas/domain';
import { firstValueFrom, Observable } from 'rxjs';
import { io, type Socket } from 'socket.io-client';
import { HubAuthService } from './hub-auth.service';

const FALLBACK_PROBLEM =
  'The hub could not do that just now. Please try again.';
const LIVE_TRANSPORTS = ['websocket'];

/** The sites feed ended because the hub will not renew the session; the list it last sent is no longer current. */
export class SitesFeedEndedError extends Error {
  constructor() {
    super('The hub ended the session, so the sites list is no longer live.');
  }
}

/** The sites a person may see, and, for the owner, who may view each one. */
@Injectable({ providedIn: 'root' })
export class HubSitesService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(HubAuthService);

  listSites(): Promise<HubSite[]> {
    return firstValueFrom(this.http.get<HubSite[]>('/api/sites'));
  }

  /**
   * The whole list again each time the hub's health reads change it, while subscribed; the hub sends it on connect too.
   * A refused reconnect renews the session once; it errors with SitesFeedEndedError when the hub will not renew it.
   */
  watchSites(): Observable<HubSite[]> {
    return new Observable<HubSite[]>((subscriber) => {
      const socket = io({
        path: HUB_LIVE_SOCKET_PATH,
        transports: LIVE_TRANSPORTS,
      });
      socket.on(HUB_LIVE_EVENTS.sites, (sites: HubSite[]) =>
        subscriber.next(sites),
      );
      this.renewSessionWhenRefused(socket, () =>
        subscriber.error(new SitesFeedEndedError()),
      );
      return () => socket.close();
    });
  }

  // Renews once per run of refusals, so a hub that keeps refusing is not asked for a session on every retry.
  private renewSessionWhenRefused(socket: Socket, endFeed: () => void): void {
    const renewal = { isRenewing: false, hasRenewedSinceConnect: false };
    socket.on('connect', () => {
      renewal.hasRenewedSinceConnect = false;
    });
    socket.on('connect_error', () => {
      if (renewal.isRenewing || renewal.hasRenewedSinceConnect) {
        return;
      }
      renewal.isRenewing = true;
      void this.renewSessionFor(socket).then(
        (isRenewed) => {
          renewal.isRenewing = false;
          renewal.hasRenewedSinceConnect = isRenewed;
          if (!isRenewed) {
            endFeed();
          }
        },
        () => {
          renewal.isRenewing = false;
        },
      );
    });
  }

  // The browser sends the renewed cookie on the next upgrade; a socket that gave up retrying is started again.
  private async renewSessionFor(socket: Socket): Promise<boolean> {
    const isRenewed = await this.auth.renewSession();
    if (isRenewed && !socket.active) {
      socket.connect();
    }
    return isRenewed;
  }

  /** A single-use ticket and the site's own address that takes it. */
  requestTicket(slug: string): Promise<HubSiteTicket> {
    return firstValueFrom(
      this.http.post<HubSiteTicket>(`/api/sites/${slug}/ticket`, null),
    );
  }

  listAccess(): Promise<HubSiteAccess[]> {
    return firstValueFrom(this.http.get<HubSiteAccess[]>('/api/sites/access'));
  }

  listPeople(): Promise<HubPerson[]> {
    return firstValueFrom(this.http.get<HubPerson[]>('/api/people'));
  }

  grantViewer(slug: string, email: string): Promise<HubSiteGrant> {
    const grant: GrantSiteAccessPayload = { email, role: 'viewer' };
    return firstValueFrom(
      this.http.post<HubSiteGrant>(`/api/sites/${slug}/grants`, grant),
    );
  }

  revoke(slug: string, personId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`/api/sites/${slug}/grants/${personId}`),
    );
  }
}

/** The hub's own words for a refused request, or a general apology when it gave none. */
export function describeProblem(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    const apiError = error.error as Partial<ApiError> | null;
    if (typeof apiError?.message === 'string') {
      return apiError.message;
    }
  }
  return FALLBACK_PROBLEM;
}

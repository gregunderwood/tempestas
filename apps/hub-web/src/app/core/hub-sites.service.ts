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

const SERVER_ENDED_CONNECTION = 'io server disconnect';

/** The sites feed ended because the hub will not renew the session; the list it last sent is no longer current. */
export class SitesFeedEndedError extends Error {
  constructor() {
    super('The hub ended the session, so the sites list is no longer live.');
  }
}

/** The whole list the hub pushed, or word that the feed dropped and the list on screen is no longer current. */
export type SitesFeedEvent =
  { kind: 'sites'; sites: HubSite[] } | { kind: 'interrupted' };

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
   * A dropped or failed connection says so until the next list arrives. A failed connection renews the session once,
   * and only when the hub no longer takes it; the hub closing the feed renews it once too. It errors with
   * SitesFeedEndedError when the hub will not renew it.
   */
  watchSites(): Observable<SitesFeedEvent> {
    return new Observable<SitesFeedEvent>((subscriber) => {
      const socket = io({
        path: HUB_LIVE_SOCKET_PATH,
        transports: LIVE_TRANSPORTS,
      });
      const renewal = this.renewSessionOncePerAdmission(socket, () =>
        subscriber.error(new SitesFeedEndedError()),
      );
      socket.on(HUB_LIVE_EVENTS.sites, (sites: HubSite[]) => {
        renewal.markAdmitted();
        subscriber.next({ kind: 'sites', sites });
      });
      socket.on('connect_error', () => {
        subscriber.next({ kind: 'interrupted' });
        renewal.renewIfSessionEnded();
      });
      socket.on('disconnect', (reason: string) => {
        subscriber.next({ kind: 'interrupted' });
        if (reason === SERVER_ENDED_CONNECTION) {
          renewal.renewAfterServerClose();
        }
      });
      return () => socket.close();
    });
  }

  // Renews at most once between lists, so a hub that keeps refusing is not asked for a session on every retry.
  private renewSessionOncePerAdmission(
    socket: Socket,
    endFeed: () => void,
  ): {
    renewIfSessionEnded: () => void;
    renewAfterServerClose: () => void;
    markAdmitted: () => void;
  } {
    const renewal = {
      isChecking: false,
      isRenewing: false,
      hasRenewedSinceAdmitted: false,
    };
    const renew = () => {
      if (renewal.isRenewing || renewal.hasRenewedSinceAdmitted) {
        return;
      }
      renewal.isRenewing = true;
      void this.renewSessionFor(socket).then(
        (isRenewed) => {
          renewal.isRenewing = false;
          renewal.hasRenewedSinceAdmitted = isRenewed;
          if (!isRenewed) {
            endFeed();
          }
        },
        () => {
          renewal.isRenewing = false;
          startAgainIfStopped(socket);
        },
      );
    };
    // A WebSocket the hub refused fails just as one the network blocked does, so the hub is asked whether the session holds.
    const renewIfSessionEnded = () => {
      if (renewal.isChecking || renewal.isRenewing) {
        return;
      }
      renewal.isChecking = true;
      void this.auth.isSessionCurrent().then(
        (isCurrent) => {
          renewal.isChecking = false;
          if (isCurrent) {
            startAgainIfStopped(socket);
            return;
          }
          renew();
        },
        () => {
          renewal.isChecking = false;
          startAgainIfStopped(socket);
        },
      );
    };
    return {
      markAdmitted: () => {
        renewal.hasRenewedSinceAdmitted = false;
      },
      renewIfSessionEnded,
      renewAfterServerClose: () => {
        if (renewal.hasRenewedSinceAdmitted) {
          endFeed();
          return;
        }
        renew();
      },
    };
  }

  // The browser sends the renewed cookie on the next upgrade; a socket the hub closed, or that gave up retrying, is started again.
  private async renewSessionFor(socket: Socket): Promise<boolean> {
    const isRenewed = await this.auth.renewSession();
    if (isRenewed) {
      startAgainIfStopped(socket);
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

function startAgainIfStopped(socket: Socket): void {
  if (!socket.active) {
    socket.connect();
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

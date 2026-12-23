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
import { io } from 'socket.io-client';

const FALLBACK_PROBLEM =
  'The hub could not do that just now. Please try again.';
const LIVE_TRANSPORTS = ['websocket'];

/** The sites a person may see, and, for the owner, who may view each one. */
@Injectable({ providedIn: 'root' })
export class HubSitesService {
  private readonly http = inject(HttpClient);

  listSites(): Promise<HubSite[]> {
    return firstValueFrom(this.http.get<HubSite[]>('/api/sites'));
  }

  /** The whole list again each time the hub's health reads change it, while subscribed; the hub sends it on connect too. */
  watchSites(): Observable<HubSite[]> {
    return new Observable<HubSite[]>((subscriber) => {
      const socket = io({
        path: HUB_LIVE_SOCKET_PATH,
        transports: LIVE_TRANSPORTS,
      });
      socket.on(HUB_LIVE_EVENTS.sites, (sites: HubSite[]) =>
        subscriber.next(sites),
      );
      return () => socket.close();
    });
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

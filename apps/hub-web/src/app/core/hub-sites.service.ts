import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type {
  ApiError,
  GrantSiteAccessPayload,
  HubPerson,
  HubSite,
  HubSiteAccess,
  HubSiteGrant,
  HubSiteTicket,
} from '@tempestas/domain';
import { firstValueFrom } from 'rxjs';

const FALLBACK_PROBLEM =
  'The hub could not do that just now. Please try again.';

/** The sites a person may see, and, for the owner, who may view each one. */
@Injectable({ providedIn: 'root' })
export class HubSitesService {
  private readonly http = inject(HttpClient);

  listSites(): Promise<HubSite[]> {
    return firstValueFrom(this.http.get<HubSite[]>('/api/sites'));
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

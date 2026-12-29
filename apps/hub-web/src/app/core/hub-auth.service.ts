import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import type { HubPerson } from '@tempestas/domain';
import { firstValueFrom } from 'rxjs';

export const SIGN_IN_ADDRESS = '/api/auth/sign-in';
const HTTP_UNAUTHORIZED = 401;
export const SESSION_RENEWAL_LOCK = 'hub-session-renewal';

/** Who is signed in, asked of the hub; the session itself lives in HTTP-only cookies the page cannot read. */
@Injectable({ providedIn: 'root' })
export class HubAuthService {
  private readonly http = inject(HttpClient);
  private readonly signedInPerson = signal<HubPerson | null>(null);
  private renewalInFlight: Promise<boolean> | null = null;

  readonly person = this.signedInPerson.asReadonly();

  async loadPerson(): Promise<HubPerson | null> {
    const person =
      (await this.askWhoIsSignedIn()) ??
      ((await this.renewSession()) ? await this.askWhoIsSignedIn() : null);
    this.signedInPerson.set(person);
    return person;
  }

  async signOut(): Promise<void> {
    await firstValueFrom(this.http.post<void>('/api/auth/sign-out', null));
    this.signedInPerson.set(null);
  }

  /** False once the hub no longer takes the access cookie; it throws when the hub cannot be reached. */
  async isSessionCurrent(): Promise<boolean> {
    return (await this.askWhoIsSignedIn()) !== null;
  }

  private async askWhoIsSignedIn(): Promise<HubPerson | null> {
    try {
      return await firstValueFrom(this.http.get<HubPerson>('/api/auth/me'));
    } catch (error) {
      if (isUnauthorized(error)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * False when the hub will not renew the session, so the person must sign in again.
   * One renewal at a time across every hub tab: the hub ends a session whose refresh token is presented twice.
   */
  renewSession(): Promise<boolean> {
    this.renewalInFlight ??= holdRenewalLock(() =>
      this.requestRenewal(),
    ).finally(() => {
      this.renewalInFlight = null;
    });
    return this.renewalInFlight;
  }

  private async requestRenewal(): Promise<boolean> {
    try {
      await firstValueFrom(this.http.post<void>('/api/auth/refresh', null));
      return true;
    } catch (error) {
      if (isUnauthorized(error)) {
        return false;
      }
      throw error;
    }
  }
}

// Each tab's request waits for the one before it, so it carries the refresh cookie that one was given.
async function holdRenewalLock(
  renew: () => Promise<boolean>,
): Promise<boolean> {
  const locks = globalThis.navigator?.locks;
  if (!locks) {
    return renew();
  }
  return await locks.request(SESSION_RENEWAL_LOCK, renew);
}

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof HttpErrorResponse && error.status === HTTP_UNAUTHORIZED
  );
}

import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import type { HubPerson } from '@tempestas/domain';
import { firstValueFrom } from 'rxjs';

export const SIGN_IN_ADDRESS = '/api/auth/sign-in';
const HTTP_UNAUTHORIZED = 401;

/** Who is signed in, asked of the hub; the session itself lives in HTTP-only cookies the page cannot read. */
@Injectable({ providedIn: 'root' })
export class HubAuthService {
  private readonly http = inject(HttpClient);
  private readonly signedInPerson = signal<HubPerson | null>(null);

  readonly person = this.signedInPerson.asReadonly();

  /** The signed-in person, refreshing the session once if its access cookie has lapsed. */
  async loadPerson(): Promise<HubPerson | null> {
    const person =
      (await this.askWhoIsSignedIn()) ??
      ((await this.refreshSession()) ? await this.askWhoIsSignedIn() : null);
    this.signedInPerson.set(person);
    return person;
  }

  async signOut(): Promise<void> {
    await firstValueFrom(this.http.post<void>('/api/auth/sign-out', null));
    this.signedInPerson.set(null);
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

  private async refreshSession(): Promise<boolean> {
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

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof HttpErrorResponse && error.status === HTTP_UNAUTHORIZED
  );
}

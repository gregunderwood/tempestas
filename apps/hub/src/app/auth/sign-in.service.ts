import { Injectable } from '@nestjs/common';
import {
  IdentityProvider,
  UntrustedReplyError,
} from '../identity/identity-provider';
import { PeopleService } from '../people/people.service';
import { decideSignIn, type SignInRefusal } from './sign-in-decision';
import { SignInAttemptsService } from './sign-in-attempts.service';
import type { IssuedSession } from './session-lifetimes';
import { SessionsService } from './sessions.service';

export interface StartedSignIn {
  authorizationUrl: URL;
  state: string;
}

export type SignInOutcome =
  | { kind: 'signed-in'; session: IssuedSession }
  | { kind: 'refused'; refusal: SignInRefusal }
  | { kind: 'failed'; reason: string };

export interface CallbackContext {
  callbackUrl: URL;
  /** The state this browser was given when it set off, from its cookie. */
  stateFromCookie: string | undefined;
  userAgent: string | null;
}

@Injectable()
export class SignInService {
  constructor(
    private readonly attempts: SignInAttemptsService,
    private readonly identityProvider: IdentityProvider,
    private readonly people: PeopleService,
    private readonly sessions: SessionsService,
  ) {}

  async start(): Promise<StartedSignIn> {
    const request = await this.attempts.begin();
    const authorizationUrl =
      await this.identityProvider.buildAuthorizationUrl(request);
    return { authorizationUrl, state: request.state };
  }

  async complete(context: CallbackContext): Promise<SignInOutcome> {
    const stateInReply = context.callbackUrl.searchParams.get('state');
    // A reply this browser did not ask for is someone signing a victim in to their own account.
    if (!context.stateFromCookie || stateInReply !== context.stateFromCookie) {
      return { kind: 'failed', reason: 'state-mismatch' };
    }
    const expected = await this.attempts.take(context.stateFromCookie);
    if (!expected) {
      return { kind: 'failed', reason: 'unknown-or-expired-attempt' };
    }
    try {
      const identity = await this.identityProvider.completeSignIn(
        context.callbackUrl,
        expected,
      );
      const decision = decideSignIn(
        identity,
        await this.people.findByEmail(identity.email),
      );
      if (!decision.isAdmitted) {
        return { kind: 'refused', refusal: decision.refusal };
      }
      await this.people.recordSignIn(decision.person, identity.displayName);
      const session = await this.sessions.start(
        decision.person.id,
        context.userAgent,
      );
      return { kind: 'signed-in', session };
    } catch (error) {
      if (error instanceof UntrustedReplyError) {
        return { kind: 'failed', reason: error.message };
      }
      throw error;
    }
  }
}

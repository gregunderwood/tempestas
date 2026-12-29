import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
} from 'openid-client';
import { LessThan, Repository } from 'typeorm';
import { Clock } from '../common/clock';
import { hashSecretToken } from '../common/secret-tokens';
import { MILLISECONDS_PER_MINUTE } from '../common/time-units';
import type { AuthorizationRequest } from '../identity/identity-provider';
import { SignInAttemptEntity } from './models';

// Long enough to pick an account and type a password, short enough that a stolen state goes stale.
export const SIGN_IN_ATTEMPT_LIFETIME_MS = 10 * MILLISECONDS_PER_MINUTE;

@Injectable()
export class SignInAttemptsService {
  constructor(
    @InjectRepository(SignInAttemptEntity)
    private readonly attempts: Repository<SignInAttemptEntity>,
    private readonly clock: Clock,
  ) {}

  async begin(): Promise<AuthorizationRequest> {
    const request: AuthorizationRequest = {
      state: randomState(),
      nonce: randomNonce(),
      codeVerifier: randomPKCECodeVerifier(),
    };
    await this.forgetExpired();
    await this.attempts.insert({
      stateHash: hashSecretToken(request.state),
      nonce: request.nonce,
      codeVerifier: request.codeVerifier,
      expiresAt: new Date(
        this.clock.now().getTime() + SIGN_IN_ATTEMPT_LIFETIME_MS,
      ),
    });
    return request;
  }

  /** Removes the attempt as it reads it, so a callback can be completed once. */
  async take(state: string): Promise<AuthorizationRequest | null> {
    const stateHash = hashSecretToken(state);
    const attempt = await this.attempts.findOneBy({ stateHash });
    if (!attempt) {
      return null;
    }
    // Losing this race means the same reply was presented twice at once.
    const removal = await this.attempts.delete({ stateHash });
    const isExpired = attempt.expiresAt <= this.clock.now();
    if (removal.affected !== 1 || isExpired) {
      return null;
    }
    return { state, nonce: attempt.nonce, codeVerifier: attempt.codeVerifier };
  }

  private async forgetExpired(): Promise<void> {
    await this.attempts.delete({ expiresAt: LessThan(this.clock.now()) });
  }
}

import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';
import { ACCESS_COOKIE, readCookie } from './session-cookies';
import { SessionsService } from './sessions.service';
import type { SignedInRequest } from './signed-in-request';

/** Checks the session on every request, so a revoked session stops working at once, not at expiry. */
@Injectable()
export class SignedInGuard implements CanActivate {
  constructor(private readonly sessions: SessionsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<SignedInRequest>();
    const sessionId = this.sessions.readSessionId(
      readCookie(request, ACCESS_COOKIE),
    );
    const person = sessionId
      ? await this.sessions.findSignedInPerson(sessionId)
      : null;
    if (!sessionId || !person) {
      throw notSignedIn();
    }
    request.signedIn = { person, sessionId };
    return true;
  }
}

export function notSignedIn(): UnauthorizedException {
  return new UnauthorizedException({
    code: ApiErrorCode.NotSignedIn,
    message: 'Sign in to continue',
  });
}

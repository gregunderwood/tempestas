import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';
import type { SignedInRequest } from './signed-in-request';

/** Runs after SignedInGuard, which puts the person on the request. */
@Injectable()
export class OwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<SignedInRequest>();
    if (!request.signedIn?.person.isOwner) {
      throw new ForbiddenException({
        code: ApiErrorCode.OwnerOnly,
        message: 'Only the hub owner can do this',
      });
    }
    return true;
  }
}

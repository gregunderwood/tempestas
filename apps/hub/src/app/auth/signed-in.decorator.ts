import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { SignedIn, SignedInRequest } from './signed-in-request';

export const CurrentSignIn = createParamDecorator(
  (_unused: unknown, context: ExecutionContext): SignedIn | undefined =>
    context.switchToHttp().getRequest<SignedInRequest>().signedIn,
);

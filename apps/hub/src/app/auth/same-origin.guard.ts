import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';
import type { Request } from 'express';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// A sibling subdomain is same-site, so the Lax session cookie alone would let its pages post here.
@Injectable()
export class SameOriginGuard implements CanActivate {
  constructor(@Inject(HUB_CONFIG) private readonly config: HubConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!UNSAFE_METHODS.has(request.method) || this.isFromHub(request)) {
      return true;
    }
    throw new ForbiddenException({
      code: ApiErrorCode.ForeignOrigin,
      message: "Changes are accepted only from the hub's own pages",
    });
  }

  private isFromHub(request: Request): boolean {
    return request.get('origin') === this.config.publicOrigin.origin;
  }
}

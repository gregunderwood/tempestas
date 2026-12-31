import {
  type CanActivate,
  ConflictException,
  type CustomDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiErrorCode } from '@tempestas/domain';
import { HardwareService } from '../hardware/hardware.service';
import { FollowedLeader } from './followed-leader';

const CHANGES_ONLY_THIS_CONTROLLER = 'changes-only-this-controller';
const LOOKING_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'OPTIONS',
]);

// Never on an endpoint that changes the system: see docs/Multi-Controller.md.
export const ChangesOnlyThisController = (): CustomDecorator =>
  SetMetadata(CHANGES_ONLY_THIS_CONTROLLER, true);

// Refuses by default, so a new endpoint is covered without being listed.
@Injectable()
export class LeaderOnlyGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(HardwareService) private readonly hardware: HardwareService,
    @Inject(FollowedLeader) private readonly followedLeader: FollowedLeader,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isAllowed =
      this.hardware.isLeader ||
      isOnlyLooking(context) ||
      this.changesOnlyThisController(context);
    if (isAllowed) return true;
    throw this.buildRefusal();
  }

  // The handler alone, so marking a controller cannot exempt every endpoint in it.
  private changesOnlyThisController(context: ExecutionContext): boolean {
    return (
      this.reflector.get<boolean | undefined>(
        CHANGES_ONLY_THIS_CONTROLLER,
        context.getHandler(),
      ) === true
    );
  }

  private buildRefusal(): ConflictException {
    const leaderName = this.followedLeader.name ?? 'the leader';
    return new ConflictException({
      code: ApiErrorCode.ControllerIsFollower,
      message: `This server is a follower, so nothing was changed. Make changes on ${leaderName}.`,
    });
  }
}

function isOnlyLooking(context: ExecutionContext): boolean {
  const { method } = context.switchToHttp().getRequest<{ method: string }>();
  return LOOKING_METHODS.has(method);
}

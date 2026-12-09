import { ConflictException } from '@nestjs/common';
import { ApiErrorCode } from '@tempestas/domain';

// Zones and what feeds them are policy, and only the leader writes policy.
export function assertIsLeader(
  isLeader: boolean,
  leaderOnlyAction: string,
): void {
  if (isLeader) return;
  throw new ConflictException({
    code: ApiErrorCode.ControllerIsFollower,
    message: `This server is a follower; only the leader ${leaderOnlyAction}.`,
  });
}

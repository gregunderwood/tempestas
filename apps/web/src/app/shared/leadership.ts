import type { SystemStatus } from '@tempestas/domain';

const UNNAMED_LEADER = 'the leader';

export function isFollowing(status: SystemStatus | null): boolean {
  return status?.isLeading === false;
}

export function nameLeader(status: SystemStatus | null): string {
  return status?.leaderName ?? UNNAMED_LEADER;
}

export function describeFollowing(leaderName: string): string {
  return `This controller is a follower: rules run, and changes are made, on ${leaderName}.`;
}

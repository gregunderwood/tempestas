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

// Admission is not copied from the leader, so a follower cannot say whether the leader admitted the node.
export function describeUnrecordedNode(leaderName: string): string {
  return `This controller does not record this agent's readings yet. Whether it is admitted is decided on ${leaderName}.`;
}

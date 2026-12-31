import { readShortHostName } from '@tempestas/machine-upgrade';
import { ControllerNames } from './controller-names';
import type { FollowedLeader } from './followed-leader';

function namesWhenFollowing(leaderName: string | null): ControllerNames {
  return new ControllerNames({ name: leaderName } as FollowedLeader);
}

describe('ControllerNames', () => {
  it('knows this server by the name the install gives its own agent', () => {
    expect(namesWhenFollowing(null).has(readShortHostName())).toBe(true);
  });

  it('knows the leader a follower follows', () => {
    expect(namesWhenFollowing('north-leader').has('north-leader')).toBe(true);
  });

  it('takes any other name for an agent', () => {
    expect(namesWhenFollowing('north-leader').has('bench-pi')).toBe(false);
  });
});

import type { SystemStatus } from '@tempestas/domain';
import {
  describeFollowing,
  describeUnrecordedNode,
  nameLeader,
} from './leadership';

describe('nameLeader', () => {
  it('uses the name the server sends', () => {
    expect(nameLeader({ leaderName: 'north-leader' } as SystemStatus)).toBe(
      'north-leader',
    );
  });

  it('says the leader when the server has no name for it', () => {
    expect(nameLeader({ isLeading: false } as SystemStatus)).toBe('the leader');
    expect(nameLeader(null)).toBe('the leader');
  });
});

describe('describeFollowing', () => {
  it('says where rules run and changes are made', () => {
    expect(describeFollowing('north-leader')).toBe(
      'This controller is a follower: rules run, and changes are made, on north-leader.',
    );
  });
});

describe('describeUnrecordedNode', () => {
  it('speaks only for this controller, and leaves admission to the leader', () => {
    expect(describeUnrecordedNode('north-leader')).toBe(
      "This controller does not record this agent's readings yet. Whether it is admitted is decided on north-leader.",
    );
  });
});

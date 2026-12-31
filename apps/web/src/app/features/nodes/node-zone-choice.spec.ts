import { NodeStatus, type Node, type Zone } from '@tempestas/domain';
import {
  chooseStartingZoneId,
  describeReadingsUse,
  describeZoneMove,
  labelZoneChoice,
} from './node-zone-choice';

const GREENHOUSE = {
  id: 'z1',
  slug: 'greenhouse',
  displayName: 'Greenhouse',
} as Zone;
const SEED_ROOM = {
  id: 'z2',
  slug: 'seed-room',
  displayName: 'Seed room',
} as Zone;

function nodeIn(
  zoneId: string | null,
  status: NodeStatus = NodeStatus.Admitted,
): Node {
  return { id: 'n1', slug: 'sim-pi', zoneId, status } as Node;
}

describe('labelZoneChoice', () => {
  it('names the zone with its slug', () => {
    expect(labelZoneChoice(SEED_ROOM)).toBe('Seed room (seed-room)');
  });
});

describe('chooseStartingZoneId', () => {
  it("starts a move on the node's own zone", () => {
    expect(
      chooseStartingZoneId(nodeIn('z1'), [GREENHOUSE, SEED_ROOM], 'move'),
    ).toBe('z1');
  });

  it('admits into the only zone there is', () => {
    expect(chooseStartingZoneId(nodeIn(null), [GREENHOUSE], 'admit')).toBe(
      'z1',
    );
  });

  it('starts an admit on the zone a pending node is already in', () => {
    expect(
      chooseStartingZoneId(
        nodeIn('z2', NodeStatus.Pending),
        [GREENHOUSE, SEED_ROOM],
        'admit',
      ),
    ).toBe('z2');
  });

  it('leaves the choice to a person when there are several zones', () => {
    expect(
      chooseStartingZoneId(nodeIn(null), [GREENHOUSE, SEED_ROOM], 'admit'),
    ).toBeNull();
  });
});

describe('describeZoneMove', () => {
  const zones = [GREENHOUSE, SEED_ROOM];

  it('says whose rules stop and start reading the node', () => {
    expect(describeZoneMove(nodeIn('z1'), zones, 'z2')).toBe(
      "Its readings stop counting for Greenhouse's rules and count for Seed room's from their next run.",
    );
  });

  it('says whose rules start reading a node that was in no zone', () => {
    expect(describeZoneMove(nodeIn(null), zones, 'z2')).toBe(
      "Its readings will count for Seed room's rules from their next run.",
    );
  });

  it('says a pending node starts counting for the chosen zone only once admitted', () => {
    expect(
      describeZoneMove(nodeIn('z1', NodeStatus.Pending), zones, 'z2'),
    ).toBe(
      "Its readings will count for Seed room's rules once it is admitted.",
    );
  });

  it('says a disabled node counts for no zone until it is admitted again', () => {
    expect(
      describeZoneMove(nodeIn('z1', NodeStatus.Disabled), zones, 'z2'),
    ).toBe(
      "Its readings are dropped while it is disabled; if it is admitted again they will count for Seed room's rules.",
    );
  });

  it('says nothing while the choice is unchanged or empty', () => {
    expect(describeZoneMove(nodeIn('z1'), zones, 'z1')).toBeNull();
    expect(describeZoneMove(nodeIn('z1'), zones, null)).toBeNull();
  });
});

describe('describeReadingsUse', () => {
  it("says an admitted node's readings count for its zone's rules", () => {
    expect(describeReadingsUse(nodeIn('z1'), false)).toBe(
      "its readings count for that zone's rules.",
    );
    expect(describeReadingsUse(nodeIn(null), false)).toBe(
      "its readings count for no zone's rules.",
    );
  });

  it('says the readings are dropped for a node not admitted', () => {
    expect(describeReadingsUse(nodeIn('z1', NodeStatus.Pending), false)).toBe(
      "its readings are dropped until it is admitted, so they count for no zone's rules.",
    );
    expect(describeReadingsUse(nodeIn('z1', NodeStatus.Disabled), false)).toBe(
      "its readings are dropped while it is disabled, so they count for no zone's rules.",
    );
  });

  it('says on a follower only that this controller does not record a node not admitted here', () => {
    for (const status of [NodeStatus.Pending, NodeStatus.Disabled]) {
      expect(describeReadingsUse(nodeIn('z1', status), true)).toBe(
        'this controller does not record its readings.',
      );
    }
    expect(describeReadingsUse(nodeIn('z1'), true)).toBe(
      "its readings count for that zone's rules.",
    );
  });
});

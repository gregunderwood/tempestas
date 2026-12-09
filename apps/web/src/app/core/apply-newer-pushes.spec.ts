import { describe, expect, it } from 'vitest';
import type { Node } from '@tempestas/domain';
import { applyNewerPushes } from './apply-newer-pushes';
import { recordEntityPush, type PushedEntities } from './entity-pushes';

const REQUESTED_AT = 1_000;
const BEFORE_REQUEST = REQUESTED_AT - 1;
const AFTER_REQUEST = REQUESTED_AT + 1;

const node = (slug: string, online: boolean): Node =>
  ({ id: `${slug}-id`, slug, online }) as Node;

function pushesOf(...pushes: [Node, number][]): PushedEntities<Node> {
  return pushes.reduce(
    (recorded, [pushedNode, receivedAt]) =>
      recordEntityPush(recorded, pushedNode, receivedAt),
    new Map() as PushedEntities<Node>,
  );
}

const describeNodes = (nodes: Node[]): string[] =>
  nodes.map((merged) => `${merged.slug}:${merged.online ? 'on' : 'off'}`);

describe('applyNewerPushes', () => {
  const fetched = {
    payload: [node('elantris', true), node('patji', true)],
    requestedAt: REQUESTED_AT,
  };

  it('shows a node going offline after the fetch', () => {
    const merged = applyNewerPushes(
      fetched,
      pushesOf([node('patji', false), AFTER_REQUEST]),
    );
    expect(describeNodes(merged)).toEqual(['elantris:on', 'patji:off']);
  });

  it('keeps the fetch over a push it already contains', () => {
    const merged = applyNewerPushes(
      fetched,
      pushesOf([node('patji', false), BEFORE_REQUEST]),
    );
    expect(describeNodes(merged)).toEqual(['elantris:on', 'patji:on']);
  });

  it('adds a node that announced itself after the fetch, in slug order', () => {
    const merged = applyNewerPushes(
      fetched,
      pushesOf([node('braize', true), AFTER_REQUEST]),
    );
    expect(describeNodes(merged)).toEqual([
      'braize:on',
      'elantris:on',
      'patji:on',
    ]);
  });

  it('does not bring back a node the fetch no longer has', () => {
    const merged = applyNewerPushes(
      fetched,
      pushesOf([node('deleted', true), BEFORE_REQUEST]),
    );
    expect(describeNodes(merged)).toEqual(['elantris:on', 'patji:on']);
  });

  it('is empty until the first fetch answers', () => {
    expect(applyNewerPushes(null, pushesOf([node('patji', true), 0]))).toEqual(
      [],
    );
  });
});

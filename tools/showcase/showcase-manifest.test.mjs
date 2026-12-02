import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeManifestItems } from './showcase-manifest.mjs';
import { findClosedIssue, selectEvidence } from './capture-plan.mjs';

const PULL_REQUEST = 270;

function buildItem(id, kind, commit) {
  return {
    id,
    kind,
    commit,
    capturedAt: '2026-12-02T06:00:00Z',
    commentMarker: `<!-- showcase-${kind} -->`,
    files: {},
    summary: `${id} at ${commit}`,
  };
}

describe('merging into the manifest', () => {
  it('starts a manifest when there is none', () => {
    const item = buildItem('configuration-api', 'api-examples', 'abc1234');
    assert.deepEqual(mergeManifestItems(null, PULL_REQUEST, [item]), {
      pullRequest: PULL_REQUEST,
      items: [item],
    });
  });

  it('replaces an item with the same id and keeps everyone else’s', () => {
    const screenshots = buildItem(
      'configuration-card',
      'screenshots',
      'old0001',
    );
    const staleApi = buildItem('configuration-api', 'api-examples', 'old0001');
    const freshApi = buildItem('configuration-api', 'api-examples', 'new0002');
    const merged = mergeManifestItems(
      { pullRequest: PULL_REQUEST, items: [screenshots, staleApi] },
      PULL_REQUEST,
      [freshApi],
    );
    assert.deepEqual(merged.items, [screenshots, freshApi]);
  });
});

describe('finding the plan for a PR', () => {
  it('reads the issue from Closes #N', () => {
    assert.equal(findClosedIssue('Closes #260.\n\nWhy it was needed.'), 260);
  });

  it('accepts the other closing keywords GitHub knows', () => {
    assert.equal(findClosedIssue('This fixes #12'), 12);
    assert.equal(findClosedIssue('Resolved #7'), 7);
  });

  it('finds nothing when the body closes no issue', () => {
    assert.equal(findClosedIssue('Part of #260.'), null);
    assert.equal(findClosedIssue(null), null);
  });

  it('selects the evidence items of one kind', () => {
    const plan = {
      evidence: [
        { id: 'card', kind: 'screenshots' },
        { id: 'api', kind: 'api-examples' },
      ],
    };
    assert.deepEqual(selectEvidence(plan, 'api-examples'), [
      { id: 'api', kind: 'api-examples' },
    ]);
  });
});

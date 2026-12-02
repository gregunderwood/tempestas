import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildManifestItems,
  buildPlayerEntry,
  formatClock,
  mergeManifestItems,
  renderWalkthroughComment,
} from './walkthrough-media.mjs';

const MEDIA = 'https://media.example/pr/270/abc1234-20261202T060000Z';
const MARKER = '<!-- showcase-walkthrough -->';

const SUMMARY = {
  name: 'node-configuration',
  title: 'Configuring a node from its page',
  durationSeconds: 71.4,
};
const CHAPTERS = [
  {
    title: 'Every load needs a cut-off choice',
    description: 'Held at a level',
    seconds: 0,
  },
  { title: 'Send', description: 'Confirm first', seconds: 48.2 },
];

function buildPlayerData() {
  return {
    pullRequest: 270,
    commit: 'abc1234',
    kind: 'walkthrough',
    videos: [buildPlayerEntry(SUMMARY, CHAPTERS, 2)],
  };
}

describe('formatClock', () => {
  it('writes minutes and seconds', () => {
    assert.equal(formatClock(71.9), '1:11');
    assert.equal(formatClock(5), '0:05');
  });
});

describe('buildPlayerEntry', () => {
  it('keeps the player shape, with the chapters as steps', () => {
    const entry = buildPlayerEntry(SUMMARY, CHAPTERS, 2);

    assert.equal(entry.spec, 'node-configuration');
    assert.equal(entry.file, 'node-configuration.mp4');
    assert.deepEqual(entry.steps, [
      { title: 'Every load needs a cut-off choice', seconds: 0 },
      { title: 'Send', seconds: 48.2 },
    ]);
  });

  it('names every file after the walkthrough, so several share one folder', () => {
    const entry = buildPlayerEntry(SUMMARY, CHAPTERS, 2);

    assert.equal(entry.gif, 'node-configuration.gif');
    assert.equal(entry.captions, 'node-configuration.captions.vtt');
    assert.equal(entry.timeline, 'node-configuration.timeline.json');
    assert.deepEqual(entry.posters, [
      'node-configuration.poster-1.png',
      'node-configuration.poster-2.png',
    ]);
    assert.equal(
      entry.script,
      'apps/web-e2e/src/walkthroughs/node-configuration.walk.ts',
    );
  });
});

describe('renderWalkthroughComment', () => {
  it('starts with its marker and shows the GIF, player and mp4', () => {
    const comment = renderWalkthroughComment(buildPlayerData(), MEDIA, MARKER);

    assert.ok(comment.startsWith(`${MARKER}\n## Walkthrough`));
    assert.ok(comment.includes(`<img src="${MEDIA}/node-configuration.gif"`));
    assert.ok(comment.includes(`(${MEDIA}/index.html)`));
    assert.ok(comment.includes(`(${MEDIA}/node-configuration.mp4)`));
    assert.ok(comment.includes(`(${MEDIA}/node-configuration.timeline.json)`));
  });

  it('lists the chapters with where each starts', () => {
    const comment = renderWalkthroughComment(buildPlayerData(), MEDIA, MARKER);

    assert.ok(comment.includes('1. 0:00 Every load needs a cut-off choice'));
    assert.ok(comment.includes('2. 0:48 Send'));
  });
});

describe('buildManifestItems', () => {
  it('describes each walkthrough as a manifest item at this commit', () => {
    const [item] = buildManifestItems(
      buildPlayerData(),
      MEDIA,
      MARKER,
      '2026-12-02T06:00:00Z',
    );

    assert.equal(item.id, 'node-configuration');
    assert.equal(item.kind, 'walkthrough');
    assert.equal(item.commit, 'abc1234');
    assert.equal(item.commentMarker, MARKER);
    assert.equal(
      item.summary,
      'Configuring a node from its page: 1:11 in 2 chapters',
    );
  });

  it('gives the files the shape present reads', () => {
    const [item] = buildManifestItems(
      buildPlayerData(),
      MEDIA,
      MARKER,
      '2026-12-02T06:00:00Z',
    );

    assert.deepEqual(item.files, {
      mp4: `${MEDIA}/node-configuration.mp4`,
      gif: `${MEDIA}/node-configuration.gif`,
      player: `${MEDIA}/index.html`,
      poster: `${MEDIA}/node-configuration.poster-2.png`,
      chapters: `${MEDIA}/node-configuration.chapters.json`,
      captions: `${MEDIA}/node-configuration.captions.vtt`,
      stills: [
        `${MEDIA}/node-configuration.poster-1.png`,
        `${MEDIA}/node-configuration.poster-2.png`,
      ],
    });
  });
});

describe('mergeManifestItems', () => {
  it('starts a manifest when there is none', () => {
    const item = { id: 'node-configuration', kind: 'walkthrough' };

    assert.deepEqual(mergeManifestItems(null, 270, [item]), {
      pullRequest: 270,
      items: [item],
    });
  });

  it('replaces its own item and keeps everyone else’s', () => {
    const screenshots = { id: 'configuration-card', kind: 'screenshots' };
    const older = {
      id: 'node-configuration',
      kind: 'walkthrough',
      commit: 'old',
    };
    const newer = {
      id: 'node-configuration',
      kind: 'walkthrough',
      commit: 'new',
    };

    const merged = mergeManifestItems(
      { pullRequest: 270, items: [screenshots, older] },
      270,
      [newer],
    );

    assert.deepEqual(merged.items, [screenshots, newer]);
  });
});

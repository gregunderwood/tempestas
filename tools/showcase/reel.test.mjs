import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlayerData,
  buildReelManifestItem,
  listReelMedia,
  parseArguments,
  renderReelComment,
} from './reel.mjs';

const MEDIA = 'https://media.example/pr/252/b52ac50-20261202T090000Z';
const HEAD = 'b52ac5035bf3424d167749bc6b2c64a02aed8ba1';
const MARKER = '<!-- showcase-reel -->';

const PLAN = {
  pullRequest: 252,
  head: HEAD,
  title: 'Configure a node from its page',
  totalSeconds: 116.8,
  segments: [
    {
      id: 'title',
      title: 'Configure a node from its page',
      startsAt: 0,
      seconds: 5.2,
    },
    {
      id: 'problem',
      title: 'Nodes were configured by hand.',
      startsAt: 5.2,
      seconds: 7.9,
    },
    {
      id: 'node-configuration',
      title: 'Configuring a node',
      startsAt: 13.1,
      seconds: 89.7,
    },
  ],
  leftOut: [
    { id: 'verified', reason: 'left out to keep the reel under two minutes' },
  ],
};

describe('the reel’s media', () => {
  it('downloads the desktop shots and the walkthrough videos, once each', () => {
    const storyboard = {
      scenes: [
        { layout: 'statement', content: {} },
        {
          layout: 'screenshots',
          content: { desktop: { before: null, after: 'after.png' } },
        },
        { layout: 'walkthrough', content: { video: 'walk.mp4' } },
        { layout: 'walkthrough', content: { video: 'walk.mp4' } },
      ],
    };
    assert.deepEqual(listReelMedia(storyboard), ['after.png', 'walk.mp4']);
  });
});

describe('the reel’s player, comment and manifest item', () => {
  it('lets the player jump to each part', () => {
    const playerData = buildPlayerData(PLAN);
    assert.equal(playerData.kind, 'reel');
    assert.equal(playerData.commit, 'b52ac50');
    assert.deepEqual(playerData.videos[0].steps[2], {
      title: 'Configuring a node',
      seconds: 13.1,
    });
  });

  it('posts on its own PR under the marker, with the GIF, the player and the mp4', () => {
    const comment = renderReelComment({
      plan: PLAN,
      mediaUrlBase: MEDIA,
      marker: MARKER,
      commentingPullRequest: 252,
    });
    assert.ok(comment.startsWith(`${MARKER}\n## Reel\n`));
    assert.match(
      comment,
      /A 1:56 reel of this PR that plays by itself, made at `b52ac50`/,
    );
    assert.match(comment, /3\. 0:13 Configuring a node/);
    assert.ok(comment.includes(`<img src="${MEDIA}/reel.gif" width="800">`));
    assert.ok(comment.includes(`(${MEDIA}/index.html)`));
    assert.ok(comment.includes(`(${MEDIA}/reel.mp4)`));
    assert.match(
      comment,
      /Not in the reel: `verified` \(left out to keep the reel under two minutes\)\./,
    );
  });

  it('names the PR it shows when posted on another', () => {
    const comment = renderReelComment({
      plan: PLAN,
      mediaUrlBase: MEDIA,
      marker: MARKER,
      commentingPullRequest: 271,
    });
    assert.match(comment, /^## Reel of #252$/m);
    assert.match(comment, /reel of PR #252 that plays/);
  });

  it('records the reel in the manifest with its four files', () => {
    const item = buildReelManifestItem({
      plan: PLAN,
      mediaUrlBase: MEDIA,
      marker: MARKER,
      capturedAt: '2026-12-02T09:00:00Z',
    });
    assert.deepEqual(item, {
      id: 'reel',
      kind: 'reel',
      commit: 'b52ac50',
      capturedAt: '2026-12-02T09:00:00Z',
      commentMarker: MARKER,
      files: {
        mp4: `${MEDIA}/reel.mp4`,
        gif: `${MEDIA}/reel.gif`,
        player: `${MEDIA}/index.html`,
        poster: `${MEDIA}/reel-poster.png`,
      },
      summary: 'Reel: 1:56 in 3 parts',
    });
  });
});

describe('the command line', () => {
  it('takes a command and a PR number', () => {
    assert.equal(parseArguments(['render', '252']).pullRequest, 252);
    assert.throws(() => parseArguments(['render']), /Usage/);
    assert.throws(() => parseArguments(['comment', '252', MEDIA]), /Usage/);
    assert.throws(() => parseArguments(['publish', '252']), /Usage/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildPlayerData,
  buildReelManifestItem,
  listReelMedia,
  parseArguments,
  readStoryboard,
  renderReelComment,
} from './reel.mjs';
import { planReel } from './reel-plan.mjs';
import { buildStoryboard } from './storyboard.mjs';
import { buildInputs } from './storyboard-fixtures.mjs';

const MEDIA = 'https://media.example/pr/252/b52ac50-20261202T090000Z';
const HEAD = 'b52ac5035bf3424d167749bc6b2c64a02aed8ba1';
const MARKER = '<!-- showcase-reel:252 -->';

const PLAN = {
  pullRequest: 252,
  head: HEAD,
  title: 'Configure a node from its page',
  totalSeconds: 116.8,
  segments: [
    {
      id: 'title',
      kind: 'card',
      title: 'Configure a node from its page',
      startsAt: 0,
      seconds: 5.2,
    },
    {
      id: 'problem',
      kind: 'card',
      title: 'Nodes were configured by hand.',
      startsAt: 5.2,
      seconds: 7.9,
    },
    {
      id: 'node-configuration',
      kind: 'walkthrough',
      title: 'Configuring a node',
      startsAt: 13.1,
      seconds: 89.7,
      staleCommits: ['d78ff75'],
    },
  ],
  leftOut: [
    {
      id: 'node-configuration-chapter-1',
      reason: 'shown inside the walkthrough clip',
    },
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
      /A 1:56 reel of this PR that plays by itself, made by `tools\/showcase\/reel.sh` from its storyboard at head `b52ac50`\. Each card is held long enough to read; the walkthrough plays at its recorded pace\./,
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

  it('says which parts were captured at another commit than head', () => {
    const comment = renderReelComment({
      plan: PLAN,
      mediaUrlBase: MEDIA,
      marker: MARKER,
      commentingPullRequest: 252,
    });
    assert.match(
      comment,
      /Captured at another commit than head, and marked so on screen: `node-configuration` at `d78ff75`\./,
    );
    assert.doesNotMatch(comment, /chapter-1/);
  });

  it('speaks of a walkthrough’s pace only when the reel has one', () => {
    const comment = renderReelComment({
      plan: {
        ...PLAN,
        segments: PLAN.segments.filter((segment) => segment.kind === 'card'),
      },
      mediaUrlBase: MEDIA,
      marker: MARKER,
      commentingPullRequest: 252,
    });
    assert.match(comment, /Each card is held long enough to read\.\n/);
    assert.doesNotMatch(comment, /recorded pace/);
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

describe('the reel’s storyboard', () => {
  it('carries the words in narration.json onto its cards', () => {
    const editedHeadline = 'Configuring a node took hand-written API calls';
    const showcaseDir = mkdtempSync(join(tmpdir(), 'reel-narration-'));
    const paths = {
      storyboard: join(showcaseDir, 'storyboard.json'),
      narration: join(showcaseDir, 'narration.json'),
    };
    writeFileSync(
      paths.storyboard,
      JSON.stringify(buildStoryboard(buildInputs())),
    );
    writeFileSync(
      paths.narration,
      JSON.stringify({
        verified: { onScreen: editedHeadline },
      }),
    );

    const storyboard = readStoryboard(paths, 270);
    const verifiedCard = planReel(storyboard, {}).segments.find(
      (segment) => segment.id === 'verified',
    );

    assert.equal(verifiedCard.card.heading, editedHeadline);
  });
});

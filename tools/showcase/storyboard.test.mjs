import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTS,
  ON_SCREEN_WORDS_AT_MOST,
  buildStoryboard,
  describePullRequestTitle,
  isCapturedAt,
} from './storyboard.mjs';
import { countWords } from './markdown-text.mjs';
import {
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import {
  API_ITEM,
  HEAD,
  MEDIA,
  OLD_COMMIT,
  RED_GREEN_ITEM,
  SCREENSHOTS_COMMENT,
  WALKTHROUGH_ITEM,
  buildInputs,
} from './storyboard-fixtures.mjs';

function buildFullStoryboard() {
  const inputs = buildInputs();
  const evidence = combineEvidence(
    [WALKTHROUGH_ITEM, API_ITEM, RED_GREEN_ITEM],
    readEvidenceFromComments(inputs.comments),
  );
  return buildStoryboard({ ...inputs, evidence });
}

function findScene(storyboard, id) {
  return storyboard.scenes.find((scene) => scene.id === id);
}

describe('the storyboard', () => {
  const storyboard = buildFullStoryboard();

  it('follows the arc from problem to what’s next', () => {
    const acts = [...new Set(storyboard.scenes.map((scene) => scene.act))];
    assert.deepEqual(acts, [
      ACTS.problem,
      ACTS.change,
      ACTS.seeIt,
      ACTS.underTheHood,
      ACTS.proof,
      ACTS.hardened,
      ACTS.next,
    ]);
  });

  it('puts the scenes in story order', () => {
    assert.deepEqual(
      storyboard.scenes.map((scene) => scene.id),
      [
        'problem',
        'change',
        'pr-screenshots-nodes-sim-pi',
        'node-configuration',
        'node-configuration-chapter-1',
        'node-configuration-chapter-2',
        'configuration-api',
        'refused-send-proof',
        'nothing-sent-unseen',
        'verified',
        'review',
        'next',
      ],
    );
  });

  it('keeps every scene to twelve words on screen, with narration and a length', () => {
    for (const scene of storyboard.scenes) {
      assert.ok(
        countWords(scene.onScreen) <= ON_SCREEN_WORDS_AT_MOST,
        scene.id,
      );
      assert.ok(scene.narration.length > 0, scene.id);
      assert.ok(scene.seconds >= 8, scene.id);
      assert.ok(scene.evidence.length > 0, scene.id);
    }
  });

  it('tells the problem and the change from the plan’s story', () => {
    const problem = findScene(storyboard, 'problem');
    assert.equal(
      problem.onScreen,
      'A node can only be configured by calling the API by hand',
    );
    assert.match(problem.narration, /nothing asks what each load does/);
    assert.match(findScene(storyboard, 'change').narration, /safety act/);
    assert.equal(problem.evidence[0].kind, 'plan');
  });

  it('matches screenshots read from the PR comment to the planned item by page', () => {
    const screenshots = findScene(storyboard, 'pr-screenshots-nodes-sim-pi');
    assert.equal(
      screenshots.onScreen,
      'The node page shows each line with its cut-off level',
    );
    assert.equal(
      screenshots.content.desktop.before,
      `${MEDIA}/nodes-sim-pi-desktop-before.png`,
    );
    assert.equal(screenshots.content.hasBefore, true);
  });

  it('shows the walkthrough with its video, then each chapter by its still', () => {
    const overview = findScene(storyboard, 'node-configuration');
    assert.equal(overview.content.video, WALKTHROUGH_ITEM.files.mp4);
    assert.equal(overview.content.picture, WALKTHROUGH_ITEM.files.poster);
    assert.match(overview.narration, /2 chapters: 1, Choose the cut-off level/);
    const firstChapter = findScene(storyboard, 'node-configuration-chapter-1');
    assert.equal(firstChapter.content.still, WALKTHROUGH_ITEM.files.stills[0]);
    assert.equal(firstChapter.seconds, 40);
  });

  it('shows the API requests before and after, flagging an unexpected status', () => {
    const api = findScene(storyboard, 'configuration-api');
    assert.deepEqual(
      api.content.requests.map((request) => request.isAsExpected),
      [true, false],
    );
    assert.match(api.narration, /answers 202, was 404 NOT_FOUND/);
  });

  it('describes each red-green spec at the base and at head', () => {
    const [spec] = findScene(storyboard, 'refused-send-proof').content.specs;
    assert.equal(spec.base, '1 of 2 tests fail');
    assert.equal(spec.head, '2 of 2 tests pass');
  });

  it('takes the safety invariant from the plan', () => {
    const safety = findScene(storyboard, 'nothing-sent-unseen');
    assert.deepEqual(safety.content.provenBy, [
      'node-configurations.service.spec.ts',
      'taldain bench run',
    ]);
  });

  it('takes the gate and the checks from Verified locally, skipping detail bullets', () => {
    const verified = findScene(storyboard, 'verified');
    assert.equal(
      verified.content.gate,
      'nx run-many passes for all 8 projects.',
    );
    assert.deepEqual(verified.content.checks, [
      {
        lead: 'Bench run on taldain',
        detail: 'Stopped the agent and watched each line fall.',
        isBench: true,
      },
    ]);
  });

  it('builds Hardened in review from the findings and their answers', () => {
    const review = findScene(storyboard, 'review');
    assert.equal(review.onScreen, '1 important finding, fixed in review');
    assert.match(review.narration, /Fixed: The card now reads the revision/);
  });

  it('lists what happens after merge', () => {
    assert.deepEqual(findScene(storyboard, 'next').content.steps, [
      'Deploy to elantris.',
      'Run the bench test on taldain again.',
    ]);
  });

  it('lists stale evidence with the command that captures it again', () => {
    assert.deepEqual(storyboard.stale, [
      {
        id: 'configuration-api',
        kind: 'api-examples',
        commit: OLD_COMMIT,
        command: 'tools/showcase/api-capture.sh 270',
      },
    ]);
    assert.deepEqual(storyboard.recaptureCommands, [
      'tools/showcase/api-capture.sh 270',
    ]);
    assert.equal(
      findScene(storyboard, 'configuration-api').evidence[0].isStale,
      true,
    );
  });

  it('names the planned evidence it leaves out, rather than faking it', () => {
    assert.deepEqual(storyboard.leftOut, [
      {
        id: 'send-events',
        kind: 'event-timeline',
        reason: 'no capture tool records this kind yet',
      },
    ]);
  });
});

describe('a scene with no evidence', () => {
  it('is left out, never faked', () => {
    const storyboard = buildStoryboard(
      buildInputs({
        comments: [],
        evidenceData: {},
        evidence: [API_ITEM],
        pullRequest: {
          number: 270,
          title: 'fix: x',
          body: 'Closes #244.',
          headSha: HEAD,
          url: '',
        },
      }),
    );
    assert.deepEqual(
      storyboard.scenes.map((scene) => scene.id),
      ['problem', 'change', 'nothing-sent-unseen'],
    );
    assert.ok(
      storyboard.leftOut.some((item) => item.id === 'configuration-card'),
    );
  });

  it('tells the problem from the PR description when there is no plan', () => {
    const storyboard = buildStoryboard(
      buildInputs({ plan: null, comments: [] }),
    );
    assert.equal(
      storyboard.scenes[0].narration,
      'Nodes were configured by hand.',
    );
    assert.equal(storyboard.issue, null);
  });
});

describe('finding a walkthrough in the plan', () => {
  function buildWalkthroughStoryboard(walkthroughItem) {
    return buildStoryboard({
      ...buildInputs({ comments: [] }),
      evidence: [walkthroughItem],
    });
  }

  it('matches the planned walkthrough by its script, though the ids differ', () => {
    const storyboard = buildWalkthroughStoryboard(WALKTHROUGH_ITEM);
    assert.equal(
      findScene(storyboard, 'node-configuration').onScreen,
      'An operator confirms a send and watches the node go up to…',
    );
    assert.ok(!storyboard.leftOut.some((item) => item.kind === 'walkthrough'));
  });

  it('falls back to the id when the item names no script', () => {
    const { script, ...withoutScript } = WALKTHROUGH_ITEM;
    assert.ok(script);
    const storyboard = buildWalkthroughStoryboard({
      ...withoutScript,
      id: 'send-walkthrough',
    });
    assert.ok(!storyboard.leftOut.some((item) => item.kind === 'walkthrough'));
  });

  it('leaves the planned walkthrough out when another script was recorded', () => {
    const storyboard = buildWalkthroughStoryboard({
      ...WALKTHROUGH_ITEM,
      script: 'apps/web-e2e/src/walkthroughs/other.walk.ts',
      commit: OLD_COMMIT,
    });
    assert.equal(
      findScene(storyboard, 'node-configuration').onScreen,
      'Configuring a node from its page: 1:10 in 2 chapters',
    );
    assert.deepEqual(
      storyboard.leftOut.find((item) => item.kind === 'walkthrough'),
      {
        id: 'send-walkthrough',
        kind: 'walkthrough',
        reason: 'planned, but not on the PR or in the manifest',
      },
    );
    assert.equal(
      storyboard.stale[0].command,
      'tools/showcase/walkthrough.sh 270 node-configuration',
    );
  });
});

describe('freshness', () => {
  it('matches a short commit against the full head', () => {
    assert.equal(isCapturedAt({ commit: HEAD.slice(0, 7) }, HEAD), true);
    assert.equal(isCapturedAt({ commit: OLD_COMMIT }, HEAD), false);
    assert.equal(isCapturedAt({ commit: null }, HEAD), false);
    assert.equal(isCapturedAt({ commit: HEAD.slice(0, 4) }, HEAD), false);
  });

  it('recaptures screenshots with the planned pages and mode', () => {
    const inputs = buildInputs();
    const [screenshots] = readEvidenceFromComments([
      { body: SCREENSHOTS_COMMENT.replaceAll(HEAD.slice(0, 7), OLD_COMMIT) },
    ]);
    const storyboard = buildStoryboard({ ...inputs, evidence: [screenshots] });
    assert.equal(
      storyboard.stale[0].command,
      'tools/pr-screenshots.sh 270 nodes/sim-pi',
    );
  });
});

describe('the title', () => {
  it('drops the conventional-commit prefix', () => {
    assert.equal(
      describePullRequestTitle('feat(tools): capture API examples'),
      'Capture API examples',
    );
  });
});

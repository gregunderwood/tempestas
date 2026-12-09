import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  CHAPTERS,
  HEAD,
  MEDIA,
  OLD_COMMIT,
  RED_GREEN_ITEM,
  ADDRESSED_COMMENT,
  PLAN,
  REVIEW_COMMENT,
  SCREENSHOTS_COMMENT,
  TERMINAL_COMMENT,
  TERMINAL_ITEM,
  TERMINAL_PLAN_ITEM,
  TERMINAL_SESSION,
  WALKTHROUGH_COMMENT,
  WALKTHROUGH_ITEM,
  buildCommentsAnsweredAs,
  buildInputs,
} from './storyboard-fixtures.mjs';
import { buildManifestItems, buildPlayerEntry } from './walkthrough-media.mjs';
import {
  HEAD_RESULTS,
  SAFETY_ITEM_ID,
  SCENARIO,
  SCENARIO_ITEM_ID,
  SCENARIO_PROOF,
  SCENARIOS_DATA_URL,
  buildPlanProvenByScenario,
  buildScenarioCapture,
} from './scenario-proof-fixtures.mjs';

function buildFullStoryboard() {
  const inputs = buildInputs();
  const evidence = combineEvidence(
    [WALKTHROUGH_ITEM, API_ITEM, RED_GREEN_ITEM],
    readEvidenceFromComments(inputs.comments),
    HEAD,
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
    assert.equal(firstChapter.content.still, WALKTHROUGH_ITEM.files.stills[1]);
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

  it('says a planned proof is still to come until the PR shows it ran', () => {
    const safety = findScene(storyboard, 'nothing-sent-unseen');
    assert.deepEqual(safety.content.proofs, [
      {
        proof: 'node-configurations.service.spec.ts',
        shownBy: null,
        failedBy: null,
      },
      {
        proof: 'taldain bench run',
        shownBy: 'the bench run on taldain in Verified locally',
        failedBy: null,
      },
    ]);
    assert.equal(safety.content.isProven, false);
    assert.match(
      safety.narration,
      /To be proven by node-configurations.service.spec.ts: the plan names it, but the PR does not show it ran yet/,
    );
  });

  it('takes the gate from GitHub’s check at head, and the checks from Verified locally', () => {
    const verified = findScene(storyboard, 'verified');
    assert.equal(
      verified.content.gate,
      'GitHub’s gate check passed at abc1234.',
    );
    assert.equal(
      verified.onScreen,
      'The gate passes at head, and it was checked for real',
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
        reason: 'the changes since 0ld0000 are unknown',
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
        gate: null,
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
        reason:
          'planned, but nothing on the PR or in this checkout’s manifest captured it',
      },
    );
    assert.equal(
      storyboard.stale[0].command,
      'tools/showcase/walkthrough.sh 270 node-configuration',
    );
  });
});

describe('the gate', () => {
  it('never comes from the body’s prose', () => {
    const storyboard = buildStoryboard({ ...buildInputs(), gate: null });
    const verified = findScene(storyboard, 'verified');
    assert.equal(verified.content.gate, null);
    assert.equal(verified.onScreen, 'Checked for real');
    assert.ok(!verified.narration.includes('run-many'));
  });
});

describe('a safety proof the PR shows', () => {
  it('counts a red-green spec that is green at head', () => {
    const plan = structuredClone(PLAN);
    plan.evidence.find((item) => item.kind === 'safety').details.provenBy = [
      'apps/server/src/app/nodes/refusal.spec.ts',
    ];
    const storyboard = buildStoryboard({
      ...buildInputs({ plan }),
      evidence: [RED_GREEN_ITEM],
    });
    const safety = findScene(storyboard, 'nothing-sent-unseen');
    assert.equal(safety.content.isProven, true);
    assert.match(
      safety.narration,
      /Proven by apps\/server\/src\/app\/nodes\/refusal.spec.ts \(green at head/,
    );
  });
});

describe('screenshots of two planned items', () => {
  const plan = structuredClone(PLAN);
  plan.evidence.push({
    id: 'zones-page',
    kind: 'screenshots',
    proves: 'The zones page lists every zone with its rules.',
    setup: '',
    capture: 'pre-review',
    details: { pages: ['zones'], mode: 'before-after', history: false },
  });
  const twoPagesComment = `${SCREENSHOTS_COMMENT}
### \`/zones\`

| | Before | After |
| --- | --- | --- |
| Desktop, 1280 px | <img src="${MEDIA}/zones-desktop-before.png" width="400"> | <img src="${MEDIA}/zones-desktop-after.png" width="400"> |
| Phone, 390 px | <img src="${MEDIA}/zones-phone-before.png" width="180"> | <img src="${MEDIA}/zones-phone-after.png" width="180"> |
`;

  function buildTwoPageStoryboard(comment) {
    return buildStoryboard({
      ...buildInputs({ plan }),
      evidence: readEvidenceFromComments([{ body: comment }]),
    });
  }

  it('headlines each page with its own planned item', () => {
    const storyboard = buildTwoPageStoryboard(twoPagesComment);
    assert.equal(
      findScene(storyboard, 'pr-screenshots-nodes-sim-pi').onScreen,
      'The node page shows each line with its cut-off level',
    );
    assert.equal(
      findScene(storyboard, 'pr-screenshots-zones').onScreen,
      'The zones page lists every zone with its rules',
    );
    assert.ok(!storyboard.leftOut.some((item) => item.kind === 'screenshots'));
  });

  it('recaptures every planned page together', () => {
    const storyboard = buildTwoPageStoryboard(
      twoPagesComment.replaceAll(HEAD.slice(0, 7), OLD_COMMIT),
    );
    assert.equal(
      storyboard.stale[0].command,
      'tools/pr-screenshots.sh 270 nodes/sim-pi zones',
    );
  });
});

describe('two planned screenshot items over the same pages (#301)', () => {
  const reportPages = ['reports/runtime', 'reports/freeze-margin'];
  const plan = {
    ...structuredClone(PLAN),
    evidence: [
      {
        id: 'report-tabs-packed',
        kind: 'screenshots',
        proves: 'Every report tab packs its cards into columns.',
        setup: '',
        capture: 'pre-review',
        details: { pages: reportPages, mode: 'before-after', history: true },
      },
      {
        id: 'report-loading-state',
        kind: 'screenshots',
        proves: 'While a report loads, the page shows a spinner.',
        setup: 'Stub: every report request held unanswered.',
        capture: 'pre-review',
        details: { pages: reportPages, mode: 'before-after', history: false },
      },
    ],
  };

  function buildReportScreenshots(id) {
    const files = Object.fromEntries(
      reportPages.flatMap((page) => {
        const filePage = page.replaceAll('/', '-');
        return ['desktop', 'phone'].flatMap((formFactor) =>
          ['before', 'after'].map((side) => {
            const key = `${filePage}-${formFactor}-${side}`;
            return [key, `${MEDIA}/${id}/${key}.png`];
          }),
        );
      }),
    );
    return { id, kind: 'screenshots', commit: HEAD, files, summary: '' };
  }

  const storyboard = buildStoryboard({
    ...buildInputs({ plan, comments: [] }),
    evidence: [
      buildReportScreenshots('pr-screenshots'),
      buildReportScreenshots('report-loading-state'),
    ],
  });

  it('headlines each capture with the plan item of its own id', () => {
    assert.equal(
      findScene(storyboard, 'report-loading-state-reports-runtime').onScreen,
      'While a report loads, the page shows a spinner',
    );
    assert.equal(
      findScene(storyboard, 'report-loading-state-reports-freeze-margin')
        .onScreen,
      'While a report loads, the page shows a spinner',
    );
  });

  it('falls back to the page for a capture whose id no plan item has', () => {
    assert.equal(
      findScene(storyboard, 'pr-screenshots-reports-runtime').onScreen,
      'Every report tab packs its cards into columns',
    );
  });

  it('gives a page only another plan item lists to that item, not to the same-id one', () => {
    const zonesPlanItem = {
      id: 'zones-listed',
      kind: 'screenshots',
      proves: 'The zones page lists every zone with its rules.',
      setup: '',
      capture: 'pre-review',
      details: { pages: ['zones'], mode: 'after-only', history: false },
    };
    const loadingState = buildReportScreenshots('report-loading-state');
    const zonesFile = `${MEDIA}/report-loading-state/zones-desktop-after.png`;
    const widerStoryboard = buildStoryboard({
      ...buildInputs({
        plan: { ...plan, evidence: [...plan.evidence, zonesPlanItem] },
        comments: [],
      }),
      evidence: [
        {
          ...loadingState,
          commit: OLD_COMMIT,
          files: { ...loadingState.files, 'zones-desktop-after': zonesFile },
        },
      ],
    });
    assert.equal(
      findScene(widerStoryboard, 'report-loading-state-zones').onScreen,
      'The zones page lists every zone with its rules',
    );
    assert.equal(
      widerStoryboard.stale[0].command,
      'tools/pr-screenshots.sh 270 reports/runtime reports/freeze-margin zones',
    );
    assert.ok(
      !widerStoryboard.leftOut.some((item) => item.id === 'zones-listed'),
    );
  });

  it('recaptures the loading state without the packed item’s history', () => {
    const staleStoryboard = buildStoryboard({
      ...buildInputs({ plan, comments: [] }),
      evidence: [
        {
          ...buildReportScreenshots('report-loading-state'),
          commit: OLD_COMMIT,
        },
      ],
    });
    assert.equal(
      staleStoryboard.stale[0].command,
      'tools/pr-screenshots.sh 270 reports/runtime reports/freeze-margin',
    );
  });
});

describe('walkthrough chapter stills (#301)', () => {
  const chapterStarts = [0, 22, 44, 67, 90, 113];
  const chapters = chapterStarts.map((seconds, index) => ({
    title: `Report ${index + 1}, loading for the first time`,
    description: '',
    seconds,
  }));
  const [reportTabs] = buildManifestItems(
    {
      pullRequest: 270,
      commit: HEAD,
      kind: 'walkthrough',
      videos: [
        buildPlayerEntry(
          {
            name: 'report-tabs',
            title: 'Moving through the reports',
            durationSeconds: 125,
          },
          chapters,
          chapters.length + 1,
        ),
      ],
    },
    MEDIA,
    '<!-- showcase-walkthrough -->',
    '2026-12-07T15:37:45Z',
  );
  const storyboard = buildStoryboard({
    ...buildInputs({
      comments: [],
      evidenceData: { [reportTabs.files.chapters]: chapters },
    }),
    evidence: [reportTabs],
  });

  it('shows each chapter as it looks once its step is done, not before it', () => {
    const stills = chapters.map(
      (chapter, index) =>
        findScene(storyboard, `report-tabs-chapter-${index + 1}`).content.still,
    );
    assert.deepEqual(
      stills,
      chapters.map(
        (chapter, index) => `${MEDIA}/report-tabs.poster-${index + 2}.png`,
      ),
    );
  });
});

describe('screenshots no plan lists', () => {
  it('keep the page’s slashes, read from the comment’s headings', () => {
    const [screenshots] = readEvidenceFromComments([
      { body: SCREENSHOTS_COMMENT.replaceAll(HEAD.slice(0, 7), OLD_COMMIT) },
    ]);
    const storyboard = buildStoryboard({
      ...buildInputs({ plan: null }),
      evidence: [screenshots],
    });
    const scene = findScene(storyboard, 'pr-screenshots-nodes-sim-pi');
    assert.equal(scene.content.page, '/nodes/sim-pi');
    assert.equal(scene.onScreen, '/nodes/sim-pi, before and after');
    assert.equal(
      storyboard.stale[0].command,
      'tools/pr-screenshots.sh 270 nodes/sim-pi',
    );
  });
});

describe('a moved page', () => {
  it('is read back in pr-screenshots.sh’s before=after form', () => {
    const [screenshots] = readEvidenceFromComments([
      {
        body: SCREENSHOTS_COMMENT.replace(
          '### `/nodes/sim-pi`',
          '### `/nodes/sim-pi`, before at `/nodes`',
        ),
      },
    ]);
    assert.deepEqual(screenshots.pages, ['nodes=nodes/sim-pi']);
  });
});

describe('a walkthrough read from its PR comment', () => {
  const evidence = readEvidenceFromComments([{ body: WALKTHROUGH_COMMENT }]);
  const storyboard = buildStoryboard({
    ...buildInputs({ comments: [] }),
    evidence,
  });

  it('is matched to the plan by its script', () => {
    assert.equal(evidence[0].script, WALKTHROUGH_ITEM.script);
    assert.ok(!storyboard.leftOut.some((item) => item.kind === 'walkthrough'));
  });

  it('shows the overview with its chapters, on the GIF, without chapter stills', () => {
    const overview = findScene(storyboard, 'node-configuration');
    assert.equal(overview.content.video, WALKTHROUGH_ITEM.files.mp4);
    assert.equal(overview.content.picture, WALKTHROUGH_ITEM.files.gif);
    assert.equal(overview.content.player, WALKTHROUGH_ITEM.files.player);
    assert.deepEqual(
      overview.content.chapters,
      CHAPTERS.map(({ title, seconds }) => ({ title, seconds })),
    );
    assert.ok(!storyboard.scenes.some((scene) => scene.layout === 'chapter'));
  });
});

describe('walkthroughs from the manifest and the PR', () => {
  it('keeps fresh comment walkthroughs beside a stale manifest one', () => {
    const otherScript = 'apps/web-e2e/src/walkthroughs/node-update.walk.ts';
    const staleManifestItem = {
      ...WALKTHROUGH_ITEM,
      id: 'node-update',
      script: otherScript,
      commit: OLD_COMMIT,
    };
    const commentItems = readEvidenceFromComments([
      { body: WALKTHROUGH_COMMENT },
    ]);
    const freshUpdate = {
      ...commentItems[0],
      id: 'node-update',
      script: otherScript,
    };
    const combined = combineEvidence(
      [staleManifestItem],
      [...commentItems, freshUpdate],
      HEAD,
    );
    assert.deepEqual(
      combined.map((item) => [item.id, item.commit]),
      [
        ['node-update', HEAD],
        ['node-configuration', HEAD],
      ],
    );
    const storyboard = buildStoryboard({
      ...buildInputs({ comments: [] }),
      evidence: combined,
    });
    assert.ok(!storyboard.leftOut.some((item) => item.kind === 'walkthrough'));
    assert.ok(!storyboard.stale.some((item) => item.kind === 'walkthrough'));
  });

  it('keeps the later of two stale copies, and the comment on a tie', () => {
    const stale = { ...API_ITEM, commit: OLD_COMMIT };
    const earlier = { ...stale, capturedAt: '2026-12-01T07:00:00Z' };
    const later = { ...stale, capturedAt: '2026-12-01T09:00:00Z' };
    const keptCopy = (manifestItem, commentItem) =>
      combineEvidence([manifestItem], [commentItem], HEAD)[0];
    assert.equal(keptCopy(earlier, later), later);
    assert.equal(keptCopy(later, earlier), later);
    const commentCopy = { ...earlier };
    assert.equal(keptCopy(earlier, commentCopy), commentCopy);
  });

  it('keeps the manifest copy when both were captured at head', () => {
    const manifestItem = { ...API_ITEM, commit: HEAD };
    const commentItem = { ...API_ITEM, commit: HEAD };
    assert.equal(
      combineEvidence([manifestItem], [commentItem], HEAD)[0],
      manifestItem,
    );
  });
});

describe('a bench proof', () => {
  function buildWithVerified(verifiedBullets) {
    const body = `Closes #244.\n\nWhy.\n\n## Verified locally\n\n${verifiedBullets}\n`;
    const storyboard = buildStoryboard(
      buildInputs({ pullRequest: { ...buildInputs().pullRequest, body } }),
    );
    return findScene(storyboard, 'nothing-sent-unseen').content.proofs[1];
  }

  it('counts only a bullet led by "Bench run on <host>:" for a proof naming that host', () => {
    assert.equal(
      buildWithVerified('- **Bench run on taldain:** each line fell.').shownBy,
      'the bench run on taldain in Verified locally',
    );
    assert.equal(
      buildWithVerified('- Bench run on taldain: each line fell.').shownBy,
      'the bench run on taldain in Verified locally',
    );
  });

  it('never infers one from prose about a bench run', () => {
    for (const bullet of [
      '- **Not bench-run on taldain yet.** That waits on the agent release.',
      '- The bench test on taldain is still to do, after merge.',
      '- **Bench run on braize:** each line fell.',
    ]) {
      assert.equal(buildWithVerified(bullet).shownBy, null, bullet);
    }
  });
});

describe('a spec proof', () => {
  it('matches the red-green spec path exactly, never part of it', () => {
    for (const [provenBy, isShown] of [
      ['apps/server/src/app/nodes/refusal.spec.ts', true],
      ['refusal.spec.ts', false],
      ['apps/server/src/app/nodes/other-refusal.spec.ts', false],
    ]) {
      const plan = structuredClone(PLAN);
      plan.evidence.find((item) => item.kind === 'safety').details.provenBy = [
        provenBy,
      ];
      const storyboard = buildStoryboard({
        ...buildInputs({ plan }),
        evidence: [RED_GREEN_ITEM],
      });
      assert.equal(
        findScene(storyboard, 'nothing-sent-unseen').content.isProven,
        isShown,
        provenBy,
      );
    }
  });
});

describe('a scenario proof (#275)', () => {
  function buildSafetyScene({
    proof = SCENARIO_PROOF,
    headResult,
    commit,
    changedFilesSinceCapture = {},
    body,
  } = {}) {
    const inputs = buildInputs({ plan: buildPlanProvenByScenario(proof) });
    const capture = headResult
      ? buildScenarioCapture({ headResult, commit })
      : null;
    const storyboard = buildStoryboard({
      ...inputs,
      pullRequest: {
        ...inputs.pullRequest,
        body: body ?? inputs.pullRequest.body,
      },
      evidence: capture ? [capture.item] : [],
      evidenceData: capture
        ? { ...inputs.evidenceData, [SCENARIOS_DATA_URL]: capture.comparison }
        : inputs.evidenceData,
      changedFilesSinceCapture,
    });
    return findScene(storyboard, SAFETY_ITEM_ID);
  }

  function buildWithVerified(verifiedBullets) {
    return buildSafetyScene({
      body: `Closes #244.\n\nWhy.\n\n## Verified locally\n\n${verifiedBullets}\n`,
    });
  }

  it('counts a scenario passing at head in the comparison, naming the commit', () => {
    const safety = buildSafetyScene({ headResult: HEAD_RESULTS.passes });
    assert.equal(safety.content.isProven, true);
    assert.equal(safety.content.isFailed, false);
    assert.deepEqual(safety.content.proofs, [
      {
        proof: SCENARIO_PROOF,
        shownBy: 'passing at head, abc1234, in the scenario comparison',
        failedBy: null,
      },
    ]);
    assert.match(safety.narration, /Proven by tools\/sandbox\/scenario.sh/);
  });

  it('reads the scenario from a command in backticks', () => {
    const safety = buildSafetyScene({
      proof: `\`tools/sandbox/scenario.sh ${SCENARIO}\``,
      headResult: HEAD_RESULTS.passes,
    });
    assert.equal(safety.content.isProven, true);
  });

  it('never reads a scenario from tools/showcase/scenarios.sh, whose first argument is a PR', () => {
    const safety = buildSafetyScene({
      proof: `tools/showcase/scenarios.sh 315 ${SCENARIO}`,
      headResult: HEAD_RESULTS.passes,
    });
    assert.equal(safety.content.isProven, false);
  });

  it('marks the proof failed when its scenario fails at head', () => {
    const safety = buildSafetyScene({ headResult: HEAD_RESULTS.fails });
    assert.equal(safety.content.isProven, false);
    assert.equal(safety.content.isFailed, true);
    assert.deepEqual(safety.content.proofs, [
      {
        proof: SCENARIO_PROOF,
        shownBy: null,
        failedBy: `${SCENARIO} fails at head, abc1234, in the scenario comparison`,
      },
    ]);
    assert.match(safety.narration, /Failed: tools\/sandbox\/scenario.sh/);
    assert.doesNotMatch(safety.narration, /Proven by|To be proven by/);
    console.log(JSON.stringify(safety.content.proofs, null, 2));
  });

  it('marks the proof failed when its scenario did not play at head', () => {
    const safety = buildSafetyScene({ headResult: HEAD_RESULTS.unplayed });
    assert.equal(safety.content.isFailed, true);
    assert.equal(
      safety.content.proofs[0].failedBy,
      `${SCENARIO} did not play at head, abc1234, in the scenario comparison`,
    );
  });

  it('keeps a comparison from before head when nothing it plays has changed', () => {
    const safety = buildSafetyScene({
      headResult: HEAD_RESULTS.passes,
      commit: OLD_COMMIT,
      changedFilesSinceCapture: { [OLD_COMMIT]: ['apps/web/src/main.ts'] },
    });
    assert.equal(
      safety.content.proofs[0].shownBy,
      'passing at 0ld0000 in the scenario comparison, and nothing it plays has changed since',
    );
  });

  it('shows a stale comparison as planned, never proven', () => {
    for (const changedFile of [
      'apps/server/src/app/rules/no-progress-check.ts',
      'apps/server/webpack.config.js',
      'apps/sim/src/burner.ts',
      'apps/agent-linux/src/failsafe.ts',
      'apps/agent-micropython/src/relays.py',
      'apps/broker/mosquitto/tempestas.acl',
      'libs/contracts/src/topics.ts',
      'tools/sandbox/scenarios/burner-will-not-light.json',
      'tools/showcase/scenarios.mjs',
      'package-lock.json',
    ]) {
      const safety = buildSafetyScene({
        headResult: HEAD_RESULTS.passes,
        commit: OLD_COMMIT,
        changedFilesSinceCapture: { [OLD_COMMIT]: [changedFile] },
      });
      assert.deepEqual(
        safety.content.proofs[0],
        { proof: SCENARIO_PROOF, shownBy: null, failedBy: null },
        changedFile,
      );
      assert.match(safety.narration, /To be proven by/, changedFile);
    }
  });

  it('names the command that plays a stale comparison again', () => {
    const inputs = buildInputs({ plan: buildPlanProvenByScenario() });
    const capture = buildScenarioCapture({
      headResult: HEAD_RESULTS.passes,
      commit: OLD_COMMIT,
    });
    const storyboard = buildStoryboard({
      ...inputs,
      evidence: [capture.item],
      evidenceData: {
        ...inputs.evidenceData,
        [SCENARIOS_DATA_URL]: capture.comparison,
      },
      changedFilesSinceCapture: {
        [OLD_COMMIT]: ['apps/agent-linux/src/failsafe.ts'],
      },
    });
    assert.equal(
      storyboard.stale.find((item) => item.id === SCENARIO_ITEM_ID).command,
      `tools/showcase/scenarios.sh ${inputs.pullRequest.number}`,
    );
  });

  it('proves a proof naming two scenarios only once both have passed', () => {
    const proof = `tools/sandbox/scenario.sh ${SCENARIO} and tools/sandbox/scenario.sh stale-co2`;
    const withOnlyOne = buildSafetyScene({
      proof,
      headResult: HEAD_RESULTS.passes,
    });
    assert.equal(withOnlyOne.content.proofs[0].shownBy, null);
    const withBoth = buildSafetyScene({
      proof,
      headResult: HEAD_RESULTS.passes,
      body: 'Closes #244.\n\nWhy.\n\n## Verified locally\n\n- **Scenario run: stale-co2.** It passed.\n',
    });
    assert.equal(
      withBoth.content.proofs[0].shownBy,
      'passing at head, abc1234, in the scenario comparison, and the scenario run of stale-co2 in Verified locally',
    );
  });

  it('marks a proof naming two scenarios failed when either fails', () => {
    const safety = buildSafetyScene({
      proof: `tools/sandbox/scenario.sh stale-co2 and tools/sandbox/scenario.sh ${SCENARIO}`,
      headResult: HEAD_RESULTS.fails,
      body: 'Closes #244.\n\nWhy.\n\n## Verified locally\n\n- **Scenario run: stale-co2.** It passed.\n',
    });
    assert.equal(safety.content.isFailed, true);
  });

  it('counts a Verified locally bullet led by "Scenario run: <name>", bold or not', () => {
    for (const bullet of [
      `- **Scenario run: ${SCENARIO}.** It raised its problem in 9.6 min.`,
      `- **Scenario run:** \`${SCENARIO}\` raised its problem in 9.6 min.`,
      `- Scenario run: ${SCENARIO}, the problem appeared in 9.6 min.`,
    ]) {
      assert.equal(
        buildWithVerified(bullet).content.proofs[0].shownBy,
        `the scenario run of ${SCENARIO} in Verified locally`,
        bullet,
      );
    }
  });

  it('never infers a scenario run from other prose', () => {
    for (const bullet of [
      `- Ran ${SCENARIO} by hand and it passed.`,
      '- **Scenario run: stale-co2.** It passed.',
      `- **Scenario comparison, by hand:** ${SCENARIO} passes.`,
    ]) {
      assert.equal(
        buildWithVerified(bullet).content.proofs[0].shownBy,
        null,
        bullet,
      );
    }
  });
});

describe('the narration of an answered finding', () => {
  function narrateReview(answerLead) {
    const comments = buildCommentsAnsweredAs(answerLead);
    return findScene(buildStoryboard(buildInputs({ comments })), 'review')
      .narration;
  }

  it('reads a Partly fixed answer under the same label as its card', () => {
    assert.match(
      narrateReview('**Important, partly fixed.**'),
      /Partly fixed: The card now reads the revision from the node's state\./,
    );
  });

  it('reads a Left answer as Left, not Declined', () => {
    const narration = narrateReview('**Important, left.**');
    assert.match(
      narration,
      /Left: The card now reads the revision from the node's state\./,
    );
    assert.doesNotMatch(narration, /Declined|not on the PR/);
  });

  it('reads a fix that opens with a link as the sentence after it, on the slide and aloud (#269)', () => {
    const comments = [1, 2].map((part) => ({
      id: part,
      body: readFileSync(
        new URL(`./review-fixtures/pr-269-${part}.md`, import.meta.url),
        'utf8',
      ),
    }));
    const review = findScene(
      buildStoryboard(buildInputs({ comments })),
      'review',
    );
    const doneWhenFix =
      "A linked comment says waits under 3 s play at real speed, node-configuration's 1.9 s wait on sim-pi plays at real speed on screen, and node-update's 8 s waits are the time-lapse proof.";
    assert.equal(review.content.findings[1].fix, doneWhenFix);
    assert.ok(review.narration.includes(`Fixed: ${doneWhenFix}`));
    assert.doesNotMatch(review.narration, /https:/);
  });
});

describe('a review stopped at the round-3 cap', () => {
  it('says so on the verified slide', () => {
    const roundThree = REVIEW_COMMENT.replace(
      'Review round 1',
      'Review round 3',
    );
    const storyboard = buildStoryboard(
      buildInputs({
        comments: [
          { id: 1, body: roundThree },
          {
            id: 2,
            body: ADDRESSED_COMMENT.replace('Round 1', 'Round 3'),
          },
        ],
      }),
    );
    const verified = findScene(storyboard, 'verified');
    assert.equal(
      verified.content.reviewNote,
      'Review stopped at the round-3 cap',
    );
    assert.match(verified.narration, /Review stopped at the round-3 cap/);
  });

  it('is not claimed for a review that ended clean', () => {
    const verified = findScene(buildFullStoryboard(), 'verified');
    assert.equal(verified.content.reviewNote, null);
  });
});

describe('slide ids', () => {
  it('are unique and at most 64 characters', () => {
    const plan = structuredClone(PLAN);
    plan.evidence.find((item) => item.kind === 'safety').id =
      'refused-send-proof';
    const longPage = `nodes/${'a'.repeat(80)}`;
    const longComment = SCREENSHOTS_COMMENT.replaceAll(
      'nodes/sim-pi',
      longPage,
    ).replaceAll('nodes-sim-pi', longPage.replace('/', '-'));
    const storyboard = buildStoryboard({
      ...buildInputs({ plan, comments: [{ id: 1, body: longComment }] }),
      evidence: combineEvidence(
        [RED_GREEN_ITEM],
        readEvidenceFromComments([{ body: longComment }]),
        HEAD,
      ),
    });
    const ids = storyboard.scenes.map((scene) => scene.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every((id) => id.length <= 64));
    assert.ok(ids.includes('refused-send-proof-2'));
  });
});

describe('what happens after merge', () => {
  it('ends a long step at a sentence', () => {
    const body = `Closes #244.\n\nWhy.\n\n## After merge\n\n- Deploy to elantris and watch the node card for a day. That waits on the bench test on taldain, which needs the heat tape wired and a cold night to prove anything.`;
    const storyboard = buildStoryboard(
      buildInputs({
        pullRequest: { ...buildInputs().pullRequest, body },
      }),
    );
    assert.deepEqual(findScene(storyboard, 'next').content.steps, [
      'Deploy to elantris and watch the node card for a day.',
    ]);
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

describe('evidence captured before head', () => {
  const NITS_CLEAN_UP = [
    'apps/server/src/app/nodes/node-configurations.service.spec.ts',
    'docs/Showcase.md',
  ];
  const DOCS_ONLY = ['docs/Safety.md', 'README.md', 'apps/web/README.md'];
  const NODE_CARD_FIX = ['apps/web/src/app/nodes/node-card.component.ts'];
  const SCREENSHOTS_COMMIT = 'fed4321';

  function buildCapturedEarlier(changedFiles, plan = PLAN) {
    const inputs = buildInputs({ plan });
    const screenshots = readEvidenceFromComments([
      {
        body: SCREENSHOTS_COMMENT.replaceAll(
          HEAD.slice(0, 7),
          SCREENSHOTS_COMMIT,
        ),
      },
    ]);
    const evidence = [
      ...screenshots,
      { ...WALKTHROUGH_ITEM, commit: OLD_COMMIT },
      API_ITEM,
      { ...RED_GREEN_ITEM, commit: OLD_COMMIT },
    ];
    return buildStoryboard({
      ...inputs,
      evidence,
      changedFilesSinceCapture: {
        [OLD_COMMIT]: changedFiles,
        [SCREENSHOTS_COMMIT]: changedFiles,
      },
    });
  }

  function listStaleIds(storyboard) {
    return storyboard.stale.map((item) => item.id);
  }

  it('stays current when the clean-up touched only a spec constant and a docs file', () => {
    const storyboard = buildCapturedEarlier(NITS_CLEAN_UP);
    assert.deepEqual(storyboard.stale, []);
    assert.deepEqual(storyboard.recaptureCommands, []);
  });

  it('stays current after a docs-only commit', () => {
    const storyboard = buildCapturedEarlier(DOCS_ONLY);
    assert.deepEqual(storyboard.stale, []);
  });

  it('lists the screenshots and walkthrough when a component on their page changed', () => {
    const storyboard = buildCapturedEarlier(NODE_CARD_FIX);
    assert.deepEqual(listStaleIds(storyboard), [
      'pr-screenshots',
      'node-configuration',
    ]);
    assert.deepEqual(storyboard.stale[0], {
      id: 'pr-screenshots',
      kind: 'screenshots',
      commit: SCREENSHOTS_COMMIT,
      reason:
        'changed since fed4321: apps/web/src/app/nodes/node-card.component.ts',
      command: 'tools/pr-screenshots.sh 270 nodes/sim-pi',
    });
    assert.deepEqual(storyboard.recaptureCommands, [
      'tools/pr-screenshots.sh 270 nodes/sim-pi',
      'tools/showcase/walkthrough.sh 270 node-configuration',
    ]);
  });

  it('lists the API examples, and the proof whose project it is, when the server changed', () => {
    const storyboard = buildCapturedEarlier([
      'apps/server/src/app/nodes/nodes.controller.ts',
      'libs/contracts/src/node.ts',
      'libs/contracts/src/zone.ts',
      'libs/contracts/src/index.ts',
    ]);
    assert.deepEqual(listStaleIds(storyboard), [
      'pr-screenshots',
      'node-configuration',
      'configuration-api',
      'refused-send-proof',
    ]);
    assert.equal(
      storyboard.stale[2].reason,
      'changed since 0ld0000: apps/server/src/app/nodes/nodes.controller.ts, libs/contracts/src/node.ts, libs/contracts/src/zone.ts and 1 more',
    );
  });

  it('counts the screenshots and walkthrough stale when the web app outside its source changed', () => {
    const storyboard = buildCapturedEarlier([
      'apps/web/public/favicon.ico',
      'apps/web/project.json',
      'apps/web/proxy.conf.json',
    ]);
    assert.deepEqual(listStaleIds(storyboard), [
      'pr-screenshots',
      'node-configuration',
    ]);
  });

  it('counts what the server shows stale when its build config changed', () => {
    const storyboard = buildCapturedEarlier(['apps/server/webpack.config.js']);
    assert.deepEqual(listStaleIds(storyboard), [
      'pr-screenshots',
      'node-configuration',
      'configuration-api',
      'refused-send-proof',
    ]);
  });

  it('keeps the screenshots current after a lint or tsconfig edit in the web app', () => {
    const storyboard = buildCapturedEarlier([
      'apps/web/eslint.config.mjs',
      'apps/web/tsconfig.app.json',
    ]);
    assert.deepEqual(storyboard.stale, []);
  });

  it('lists a red-green proof when its own spec changed, and only that', () => {
    const storyboard = buildCapturedEarlier([
      'apps/server/src/app/nodes/refusal.spec.ts',
    ]);
    assert.deepEqual(listStaleIds(storyboard), ['refused-send-proof']);
  });

  it('lists a red-green proof when its project changed outside the app source', () => {
    const storyboard = buildCapturedEarlier(['apps/server/vite.config.mts']);
    assert.deepEqual(listStaleIds(storyboard), ['refused-send-proof']);
  });

  it('counts a walkthrough stale when its own script changed', () => {
    const storyboard = buildCapturedEarlier([WALKTHROUGH_ITEM.script]);
    assert.deepEqual(listStaleIds(storyboard), ['node-configuration']);
  });

  it('counts a walkthrough stale when its recorder changed', () => {
    const storyboard = buildCapturedEarlier([
      'apps/web-e2e/src/support/walkthrough/overlays.ts',
    ]);
    assert.deepEqual(listStaleIds(storyboard), ['node-configuration']);
  });

  it('counts a walkthrough stale when a helper its script imports changed', () => {
    const storyboard = buildCapturedEarlier([
      'apps/web-e2e/src/support/simulated-pi.ts',
    ]);
    assert.deepEqual(listStaleIds(storyboard), ['node-configuration']);
  });

  it('counts a walkthrough stale when its stack setup changed, but not for a stack spec', () => {
    const storyboard = buildCapturedEarlier([
      'apps/web-e2e/src/stack/test-devices.ts',
      'apps/web-e2e/src/stack/device-form.spec.ts',
    ]);
    assert.deepEqual(
      storyboard.stale[0].reason,
      'changed since 0ld0000: apps/web-e2e/src/stack/test-devices.ts',
    );
    assert.deepEqual(listStaleIds(storyboard), ['node-configuration']);
  });

  it('counts everything captured on a stack stale when the readings it is seeded with changed', () => {
    const storyboard = buildCapturedEarlier([
      'tools/lib/simulated-readings.mjs',
      'tools/lib/simulated-readings.test.mjs',
    ]);
    assert.deepEqual(listStaleIds(storyboard), [
      'pr-screenshots',
      'node-configuration',
      'configuration-api',
    ]);
    assert.equal(
      storyboard.stale[0].reason,
      'changed since fed4321: tools/lib/simulated-readings.mjs',
    );
  });

  it('counts the screenshots stale when their capture tool changed', () => {
    const storyboard = buildCapturedEarlier(['tools/pr-screenshots.sh']);
    assert.deepEqual(listStaleIds(storyboard), ['pr-screenshots']);
  });

  it('counts a walkthrough stale when its pacing or captions changed', () => {
    const storyboard = buildCapturedEarlier([
      'tools/showcase/pacing.mjs',
      'tools/showcase/caption-placement.mjs',
      'tools/showcase/pacing.test.mjs',
    ]);
    assert.deepEqual(listStaleIds(storyboard), ['node-configuration']);
    assert.equal(
      storyboard.stale[0].reason,
      'changed since 0ld0000: tools/showcase/pacing.mjs, tools/showcase/caption-placement.mjs',
    );
  });

  it('counts a walkthrough stale when the tool and stack that record it changed', () => {
    const storyboard = buildCapturedEarlier([
      'tools/showcase/walkthrough.sh',
      'apps/web-e2e/playwright.walkthrough.config.ts',
      'tools/e2e-stack.sh',
    ]);
    assert.deepEqual(listStaleIds(storyboard), ['node-configuration']);
  });

  it('counts the API examples stale when the fake stack they run on changed', () => {
    const storyboard = buildCapturedEarlier(['tools/lib/fake-stack.sh']);
    assert.deepEqual(listStaleIds(storyboard), [
      'pr-screenshots',
      'node-configuration',
      'configuration-api',
    ]);
  });

  it('counts the API examples stale when their capture tool changed', () => {
    const storyboard = buildCapturedEarlier(['tools/showcase/api-capture.mjs']);
    assert.deepEqual(listStaleIds(storyboard), ['configuration-api']);
  });

  it('counts every item stale when the installed packages changed', () => {
    const storyboard = buildCapturedEarlier(['package-lock.json']);
    assert.deepEqual(listStaleIds(storyboard), [
      'pr-screenshots',
      'node-configuration',
      'configuration-api',
      'refused-send-proof',
    ]);
  });

  it('lists a red-green proof when only a shared library its spec imports changed', () => {
    const storyboard = buildCapturedEarlier([
      'libs/domain/src/lib/thermostat.ts',
    ]);
    assert.ok(listStaleIds(storyboard).includes('refused-send-proof'));
    assert.equal(
      storyboard.stale.find((item) => item.id === 'refused-send-proof').reason,
      'changed since 0ld0000: libs/domain/src/lib/thermostat.ts',
    );
  });

  it('counts an item stale, with the reason, when its capture commit cannot be found', () => {
    const storyboard = buildCapturedEarlier(null);
    assert.deepEqual(
      storyboard.stale.map((item) => item.reason),
      [
        'capture commit fed4321 cannot be found',
        'capture commit 0ld0000 cannot be found',
        'capture commit 0ld0000 cannot be found',
        'capture commit 0ld0000 cannot be found',
      ],
    );
  });

  it('marks current evidence as captured before head, not as stale', () => {
    const storyboard = buildCapturedEarlier(NITS_CLEAN_UP);
    const [reference] = findScene(storyboard, 'configuration-api').evidence;
    assert.equal(reference.isStale, false);
    assert.equal(reference.isCapturedAtHead, false);
  });

  it('shows a proof as run when nothing it runs changed since', () => {
    const plan = structuredClone(PLAN);
    plan.evidence.find((item) => item.kind === 'safety').details.provenBy = [
      'apps/server/src/app/nodes/refusal.spec.ts',
    ];
    const storyboard = buildCapturedEarlier(NITS_CLEAN_UP, plan);
    const safety = findScene(storyboard, 'nothing-sent-unseen');
    assert.equal(safety.content.isProven, true);
    assert.match(
      safety.narration,
      /green at 0ld0000 in the red-green run, and nothing it runs has changed since/,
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

describe('a terminal session', () => {
  const planWithTerminal = {
    ...PLAN,
    evidence: [...PLAN.evidence, TERMINAL_PLAN_ITEM],
  };

  function buildTerminalStoryboard({
    evidence = [TERMINAL_ITEM],
    changedFiles,
  } = {}) {
    return buildStoryboard(
      buildInputs({
        plan: planWithTerminal,
        evidence,
        evidenceData: { [TERMINAL_ITEM.files.data]: TERMINAL_SESSION },
        changedFilesSinceCapture:
          changedFiles === undefined ? {} : { [OLD_COMMIT]: changedFiles },
      }),
    );
  }

  function findTerminalScene(storyboard) {
    return storyboard.scenes.find((scene) => scene.layout === 'terminal');
  }

  it('becomes a See it slide with its video, the command and the end of its transcript', () => {
    const scene = findTerminalScene(buildTerminalStoryboard());
    assert.equal(scene.id, 'agent-update');
    assert.equal(scene.act, ACTS.seeIt);
    assert.equal(scene.content.video, TERMINAL_ITEM.files.mp4);
    assert.equal(scene.content.picture, TERMINAL_ITEM.files.poster);
    assert.equal(scene.content.command, 'tools/agent-update.sh --dry-run');
    assert.equal(scene.content.exitCode, 0);
    assert.match(scene.content.transcript, /now 1\.3\.0$/);
    assert.match(scene.narration, /^The agent updates itself.*exits 0\./);
  });

  it('is no longer left out of the deck', () => {
    const storyboard = buildTerminalStoryboard();
    assert.equal(
      storyboard.leftOut.some((item) => item.id === TERMINAL_PLAN_ITEM.id),
      false,
    );
  });

  it('is left out, with its reason, when nothing captured it', () => {
    const storyboard = buildTerminalStoryboard({ evidence: [] });
    assert.deepEqual(
      storyboard.leftOut.find((item) => item.id === TERMINAL_PLAN_ITEM.id),
      {
        id: 'agent-update',
        kind: 'terminal',
        reason:
          'planned, but nothing on the PR or in this checkout’s manifest captured it',
      },
    );
  });

  it('turns stale when any file but docs and tests changes, since the command can run anything', () => {
    const oldItem = { ...TERMINAL_ITEM, commit: OLD_COMMIT };
    const staleAfter = (changedFiles) =>
      buildTerminalStoryboard({ evidence: [oldItem], changedFiles }).stale;
    assert.deepEqual(staleAfter(['docs/Showcase.md', 'tools/x.test.mjs']), []);
    const [stale] = staleAfter(['packaging/debian/postinst']);
    assert.equal(
      stale.reason,
      'changed since 0ld0000: packaging/debian/postinst',
    );
    assert.equal(
      stale.command,
      'tools/showcase/terminal.sh 270 agent-update -- tools/agent-update.sh --dry-run',
    );
  });

  it('names the plan file in its recapture command when present.sh was given one', () => {
    const [stale] = buildStoryboard(
      buildInputs({
        plan: planWithTerminal,
        planFile: 'dist/showcase/plans/283.json',
        evidence: [{ ...TERMINAL_ITEM, commit: OLD_COMMIT }],
        evidenceData: { [TERMINAL_ITEM.files.data]: TERMINAL_SESSION },
        changedFilesSinceCapture: { [OLD_COMMIT]: ['tools/x.mjs'] },
      }),
    ).stale;
    assert.equal(
      stale.command,
      'tools/showcase/terminal.sh --plan dist/showcase/plans/283.json 270 agent-update -- tools/agent-update.sh --dry-run',
    );
  });

  it('narrates a token it masked without a variable', () => {
    const scene = findTerminalScene(
      buildStoryboard(
        buildInputs({
          plan: planWithTerminal,
          evidence: [TERMINAL_ITEM],
          evidenceData: {
            [TERMINAL_ITEM.files.data]: {
              ...TERMINAL_SESSION,
              maskedPatterns: ['a password in a URL'],
            },
          },
        }),
      ),
    );
    assert.match(
      scene.narration,
      /A password in a URL is masked wherever it was printed\.$/,
    );
    assert.deepEqual(scene.content.maskedCredentials, ['a password in a URL']);
  });

  it('is read back from its Terminal comment when this checkout has no manifest', () => {
    const [item] = readEvidenceFromComments([
      { body: 'unrelated' },
      { body: TERMINAL_COMMENT },
    ]);
    assert.deepEqual(item, {
      id: 'agent-update',
      kind: 'terminal',
      commit: HEAD.slice(0, 7),
      commentMarker: '<!-- showcase-terminal:agent-update -->',
      command: 'tools/agent-update.sh --dry-run',
      files: TERMINAL_ITEM.files,
      summary: '$ tools/agent-update.sh --dry-run',
    });
  });
});

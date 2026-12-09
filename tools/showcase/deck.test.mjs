import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, listDeckMedia, renderDeck } from './deck.mjs';
import { buildStoryboard } from './storyboard.mjs';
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
  TERMINAL_ITEM,
  TERMINAL_SESSION,
  WALKTHROUGH_ITEM,
  buildCommentsAnsweredAs,
  buildInputs,
} from './storyboard-fixtures.mjs';
import {
  HEAD_RESULTS,
  SCENARIOS_DATA_URL,
  buildPlanProvenByScenario,
  buildScenarioCapture,
} from './scenario-proof-fixtures.mjs';

function buildStoryboardForDeck(overrides) {
  const inputs = buildInputs(overrides);
  return buildStoryboard({
    ...inputs,
    evidence: combineEvidence(
      [WALKTHROUGH_ITEM, API_ITEM, RED_GREEN_ITEM],
      readEvidenceFromComments(inputs.comments),
      HEAD,
    ),
  });
}

function countMatches(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function findSlide(page, slideId) {
  const start = page.indexOf(`<section id="${slideId}"`);
  assert.notEqual(start, -1, `no slide ${slideId}`);
  return page.slice(
    start,
    page.indexOf('</section>', start) + '</section>'.length,
  );
}

function listSlideIds(page) {
  return [...page.matchAll(/<section id="([^"]+)"/g)].map((match) => match[1]);
}

describe('the cover slide', () => {
  const coverOf = (pullRequestBody) =>
    findSlide(
      renderDeck(
        buildStoryboardForDeck({
          pullRequest: { ...buildInputs().pullRequest, body: pullRequestBody },
        }),
      )['index.html'],
      'cover',
    );

  it('says the PR closes the issue its body closes', () => {
    assert.match(coverOf('Closes #244.\n\nWhy.'), /PR #270 · closes #244/);
  });

  it('says a Part of PR is only part of its issue', () => {
    const cover = coverOf('Part of #244.\n\nWhy.');
    assert.match(cover, /PR #270 · part of #244/);
    assert.doesNotMatch(cover, /closes/);
  });
});

describe('the deck page', () => {
  const storyboard = buildStoryboardForDeck();
  const files = renderDeck(storyboard);
  const page = files['index.html'];
  const slide = (slideId) => findSlide(page, slideId);

  it('writes one page and the deck stylesheet it links', () => {
    assert.deepEqual(Object.keys(files).sort(), ['deck.css', 'index.html']);
    assert.match(page, /^<!doctype html>/);
    assert.match(
      page,
      /<title>PR #270: Configure a node from its page<\/title>/,
    );
    assert.match(page, /<link rel="stylesheet" href="deck.css">/);
    assert.ok(files['deck.css'].includes('section {'));
  });

  it('holds the cover first and every scene after, each with its notes in an aside', () => {
    assert.deepEqual(listSlideIds(page), [
      'cover',
      ...storyboard.scenes.map((scene) => scene.id),
    ]);
    for (const slideId of listSlideIds(page)) {
      assert.match(
        slide(slideId),
        /<aside>[^<]+<\/aside>\n<\/section>$/,
        slideId,
      );
    }
  });

  it('links each screenshot by its media bucket url', () => {
    const shots = slide('pr-screenshots-nodes-sim-pi');
    for (const name of [
      'desktop-before',
      'phone-before',
      'desktop-after',
      'phone-after',
    ]) {
      assert.ok(
        shots.includes(`src="${MEDIA}/nodes-sim-pi-${name}.png"`),
        name,
      );
    }
  });

  it('never draws an empty frame for a picture the evidence lacks', () => {
    const withoutPhoneBefore = structuredClone(storyboard);
    withoutPhoneBefore.scenes.find(
      (scene) => scene.id === 'pr-screenshots-nodes-sim-pi',
    ).content.phone.before = null;
    const shots = findSlide(
      renderDeck(withoutPhoneBefore)['index.html'],
      'pr-screenshots-nodes-sim-pi',
    );
    assert.equal(countMatches(shots, /<img /g), 3);
    assert.ok(!shots.includes('src=""'));
    assert.ok(!page.includes('missing'));
  });

  it('plays the walkthrough’s mp4 from the bucket on its poster, and links to the player', () => {
    const walkthrough = slide('node-configuration');
    assert.ok(
      walkthrough.includes(
        `<video class="video-frame" src="${WALKTHROUGH_ITEM.files.mp4}" poster="${WALKTHROUGH_ITEM.files.poster}" controls playsinline preload="none"`,
      ),
    );
    assert.ok(
      walkthrough.includes(`<a href="${WALKTHROUGH_ITEM.files.player}">`),
    );
    assert.ok(walkthrough.includes('<li>0:40 Send and wait</li>'));
  });

  it('plays a walkthrough of any size, since nothing is uploaded with the deck', () => {
    assert.ok(!page.includes('data-video'));
    assert.ok(!page.includes('/_blob/'));
  });

  it('shows the walkthrough’s picture when it has no video', () => {
    const withoutVideo = structuredClone(storyboard);
    withoutVideo.scenes.find(
      (scene) => scene.id === 'node-configuration',
    ).content.video = null;
    const walkthrough = findSlide(
      renderDeck(withoutVideo)['index.html'],
      'node-configuration',
    );
    assert.ok(!walkthrough.includes('<video'));
    assert.ok(
      walkthrough.includes(
        `<img class="video-frame" src="${WALKTHROUGH_ITEM.files.poster}"`,
      ),
    );
  });

  it('shows a chapter by its still from the bucket', () => {
    assert.ok(
      slide('node-configuration-chapter-2').includes(
        `src="${WALKTHROUGH_ITEM.files.stills[2]}"`,
      ),
    );
  });

  it('runs the player, with the notes toggle and keys, and prints a slide a page', () => {
    assert.match(
      page,
      /<button type="button" data-action="notes" aria-pressed="false">Notes<\/button>/,
    );
    assert.match(
      page,
      /\(function runDeckPlayer\(\s*slideWidth,\s*slideHeight,\s*silentSlideMilliseconds,?\s*\)/,
    );
    assert.match(page, /\}\)\(1920, 1080, 4000\);/);
    assert.match(page, /@page \{\n {4}size: 1920px 1080px;/);
    assert.match(page, /break-after: page;/);
  });

  it('leaves a drag on the walkthrough’s seek bar to the video, never a swipe', () => {
    assert.match(
      page,
      /addEventListener\('pointerdown', \(event\) => \{\n\s*forgetSwipe\(\);\n\s*if \(startsOnVideo\(event\)\) return;/,
    );
    assert.match(page, /return Boolean\(event\.target\.closest\('video'\)\);/);
  });

  it('forgets a press released off the stage, so a later click on the video is never a swipe', () => {
    assert.match(page, /addEventListener\('pointercancel', forgetSwipe\);/);
    assert.match(page, /addEventListener\('pointerleave', forgetSwipe\);/);
  });

  it('leaves the space bar and the arrow keys to a focused video', () => {
    assert.match(
      page,
      /const VIDEO_KEYS = \[' ', 'ArrowLeft', 'ArrowRight'\];/,
    );
    assert.match(
      page,
      /if \(event\.target\.closest\('video'\)\) return VIDEO_KEYS\.includes\(event\.key\);/,
    );
  });

  it('loads the fonts the reel player uses, beside the deck’s headline face', () => {
    assert.match(
      page,
      /family=Inter:[^"]*family=JetBrains\+Mono:[^"]*family=Space\+Grotesk/,
    );
  });

  it('marks stale evidence in the footer', () => {
    assert.match(
      slide('configuration-api'),
      /configuration-api, captured at 0ld0000, older than head abc1234/,
    );
  });

  it('says evidence captured before head is current when nothing it shows changed since', () => {
    const inputs = buildInputs();
    const currentPage = renderDeck(
      buildStoryboard({
        ...inputs,
        evidence: [API_ITEM],
        changedFilesSinceCapture: { [OLD_COMMIT]: ['docs/Showcase.md'] },
      }),
    )['index.html'];
    assert.match(
      findSlide(currentPage, 'configuration-api'),
      /configuration-api, captured at 0ld0000; nothing it shows has changed since/,
    );
  });

  it('heads a proof the PR does not show yet as planned', () => {
    const safety = slide('nothing-sent-unseen');
    assert.match(safety, /<h3 class="list-title">Planned proof<\/h3>/);
    assert.match(
      safety,
      /node-configurations.service.spec.ts <span class="proof-status">\(not shown on the PR yet\)/,
    );
  });

  it('heads a failed scenario proof as failed, marked apart (#275)', () => {
    const capture = buildScenarioCapture({ headResult: HEAD_RESULTS.fails });
    const inputs = buildInputs({ plan: buildPlanProvenByScenario() });
    const failedPage = renderDeck(
      buildStoryboard({
        ...inputs,
        evidence: [capture.item],
        evidenceData: { [SCENARIOS_DATA_URL]: capture.comparison },
      }),
    )['index.html'];
    const safety = findSlide(failedPage, 'nothing-sent-unseen');
    assert.match(safety, /<h3 class="list-title">Proof failed<\/h3>/);
    assert.match(
      safety,
      /<li class="failed-proof">tools\/sandbox\/scenario.sh burner-will-not-light.*\(failed: burner-will-not-light fails at head, abc1234, in the scenario comparison\)/,
    );
  });

  it('cites the GitHub gate check on the verified slide', () => {
    assert.match(
      slide('verified'),
      /GitHub gate check at abc1234 · Verified locally/,
    );
  });

  it('gives a statement slide its class once', () => {
    assert.match(
      slide('problem'),
      /<section id="problem" class="statement dark"/,
    );
  });

  it('says an unexpected status in the API table', () => {
    assert.ok(
      slide('configuration-api').includes('<td>400, expected 409</td>'),
    );
  });

  it('refuses a storyboard edited past twelve words on screen', () => {
    const wordy = {
      ...storyboard,
      scenes: [
        {
          ...storyboard.scenes[0],
          onScreen:
            'one two three four five six seven eight nine ten eleven twelve thirteen',
        },
      ],
    };
    assert.throws(
      () => renderDeck(wordy),
      /more than 12 words on screen: problem/,
    );
  });
});

describe('the media a deck needs', () => {
  it('lists each image once, and the walkthrough video', () => {
    const media = listDeckMedia(buildStoryboardForDeck());
    assert.equal(media.filter((medium) => medium.role === 'video').length, 1);
    assert.equal(new Set(media.map((medium) => medium.url)).size, media.length);
    assert.ok(
      media.some(
        (medium) => medium.url === `${MEDIA}/nodes-sim-pi-phone-after.png`,
      ),
    );
    assert.ok(
      media.some((medium) => medium.url === WALKTHROUGH_ITEM.files.stills[1]),
    );
  });
});

describe('escaping', () => {
  it('escapes markup in slide text', () => {
    assert.equal(escapeHtml('<b> & </b>'), '&lt;b&gt; &amp; &lt;/b&gt;');
  });
});

describe('the answer on a finding card', () => {
  function renderReviewSlide(answerLead) {
    const storyboard = buildStoryboardForDeck({
      comments: buildCommentsAnsweredAs(answerLead),
    });
    return findSlide(renderDeck(storyboard)['index.html'], 'review');
  }

  it('labels a Partly fixed answer with its fix', () => {
    const slide = renderReviewSlide('**Important, partly fixed.**');
    assert.match(
      slide,
      /<b>Partly fixed:<\/b> The card now reads the revision from the node's state\.<\/p>/,
    );
    assert.doesNotMatch(slide, /The answer is not on the PR/);
  });

  it('labels a Left answer with its reason, not as Declined', () => {
    const slide = renderReviewSlide('**Important, left.**');
    assert.match(
      slide,
      /<b>Left:<\/b> The card now reads the revision from the node's state\.<\/p>/,
    );
    assert.doesNotMatch(slide, /Declined|The answer is not on the PR/);
  });

  it('says the answer is not on the PR only for a finding with no answer', () => {
    const comments = buildInputs().comments.filter(
      (comment) => comment.id !== 3,
    );
    const slide = findSlide(
      renderDeck(buildStoryboardForDeck({ comments }))['index.html'],
      'review',
    );
    assert.match(
      slide,
      /<p class="finding-fix">The answer is not on the PR\.<\/p>/,
    );
  });
});

describe('slides edited in the narration step', () => {
  function renderEdited(editScenes) {
    const storyboard = structuredClone(buildStoryboardForDeck());
    editScenes?.(storyboard);
    return renderDeck(storyboard)['index.html'];
  }

  it('shows a crop the narration step points at, beside the phone shot', () => {
    const page = renderEdited((storyboard) => {
      storyboard.scenes.find(
        (scene) => scene.id === 'pr-screenshots-nodes-sim-pi',
      ).content.focus = {
        url: 'crops/nodes-sim-pi-card.png',
        alt: 'The Configuration card',
        label: 'After: the Configuration card',
      };
    });
    const slide = findSlide(page, 'pr-screenshots-nodes-sim-pi');
    assert.match(slide, /After: the Configuration card/);
    assert.match(slide, /src="crops\/nodes-sim-pi-card.png"/);
    assert.equal(countMatches(slide, /<img /g), 2);
  });

  it('ends a long finding at a sentence', () => {
    const page = renderEdited((storyboard) => {
      const [finding] = storyboard.scenes.find((scene) => scene.id === 'review')
        .content.findings;
      finding.fix =
        'The card now reads the revision from the node state. It also refetches every send whenever the socket brings a new outcome, so a stale list never shows after a reconnect or a reload of the page.';
    });
    assert.match(
      findSlide(page, 'review'),
      /<b>Fixed:<\/b> The card now reads the revision from the node state\.<\/p>/,
    );
  });

  it('says on the cover where the story came from', () => {
    const withPlan = renderEdited();
    assert.match(
      findSlide(withPlan, 'cover'),
      /from the showcase plan on #244 and the evidence/,
    );
    const withoutPlan = renderEdited((storyboard) => {
      storyboard.issue = null;
    });
    assert.match(
      findSlide(withoutPlan, 'cover'),
      /from the PR body and the evidence/,
    );
  });

  it('says a review stopped at the cap, and links the gate run', () => {
    const page = renderEdited((storyboard) => {
      storyboard.scenes.find(
        (scene) => scene.id === 'verified',
      ).content.reviewNote = 'Review stopped at the round-3 cap';
    });
    const slide = findSlide(page, 'verified');
    assert.match(slide, /<b>Review stopped at the round-3 cap\.<\/b>/);
    assert.match(
      slide,
      /<a href="https:\/\/github.com\/owner\/repo\/actions\/runs\/1\/job\/2">See the run<\/a>/,
    );
  });
});

describe('a terminal slide', () => {
  function renderTerminalSlide(files) {
    const storyboard = buildStoryboard(
      buildInputs({
        evidence: [{ ...TERMINAL_ITEM, files }],
        evidenceData: { [TERMINAL_ITEM.files.data]: TERMINAL_SESSION },
      }),
    );
    return {
      slide: findSlide(renderDeck(storyboard)['index.html'], 'agent-update'),
      media: listDeckMedia(storyboard),
    };
  }

  it('plays the session’s mp4 on its last screen, beside the command and how it ended', () => {
    const { slide, media } = renderTerminalSlide(TERMINAL_ITEM.files);
    assert.match(
      slide,
      new RegExp(
        `<video[^>]+src="${TERMINAL_ITEM.files.mp4}" poster="${TERMINAL_ITEM.files.poster}"`,
      ),
    );
    assert.match(
      slide,
      /<p class="command">\$ tools\/agent-update.sh --dry-run<\/p>/,
    );
    assert.match(slide, /Exited 0/);
    assert.match(slide, new RegExp(`href="${TERMINAL_ITEM.files.player}"`));
    assert.deepEqual(
      media.map((medium) => medium.role),
      ['image', 'video'],
    );
  });

  it('shows the still and the end of the transcript when there is no video', () => {
    const { slide } = renderTerminalSlide({
      ...TERMINAL_ITEM.files,
      mp4: undefined,
    });
    assert.doesNotMatch(slide, /<video/);
    assert.match(
      slide,
      new RegExp(
        `<img class="video-frame" src="${TERMINAL_ITEM.files.poster}"`,
      ),
    );
    assert.match(
      slide,
      /<pre class="transcript">\$ tools\/agent-update.sh --dry-run\nnow 1.3.0<\/pre>/,
    );
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import {
  CARD_SPACE,
  countCardWords,
  describeEndCard,
  describeSceneCard,
  describeTitleCard,
  fitDetailsOnCard,
  isCardScene,
  measureDetailPixels,
  renderCardPage,
  renderOverlayPage,
} from './reel-cards.mjs';
import { buildStoryboard } from './storyboard.mjs';
import {
  API_ITEM,
  HEAD,
  RED_GREEN_ITEM,
  WALKTHROUGH_ITEM,
  buildInputs,
} from './storyboard-fixtures.mjs';

function buildFullStoryboard() {
  const inputs = buildInputs();
  const evidence = combineEvidence(
    [WALKTHROUGH_ITEM, API_ITEM, RED_GREEN_ITEM],
    readEvidenceFromComments(inputs.comments),
    HEAD,
  );
  return buildStoryboard({ ...inputs, evidence });
}

function describeCardFor(storyboard, id) {
  return describeSceneCard(
    storyboard,
    storyboard.scenes.find((scene) => scene.id === id),
  );
}

describe('reel cards', () => {
  const storyboard = buildFullStoryboard();

  it('makes a card of every text scene, and not of pictures or clips', () => {
    const layouts = storyboard.scenes
      .filter(isCardScene)
      .map((scene) => scene.layout);
    assert.ok(layouts.includes('statement'));
    assert.ok(layouts.includes('api-examples'));
    assert.ok(!layouts.includes('screenshots'));
    assert.ok(!layouts.includes('walkthrough'));
  });

  it('heads a story card with its whole first sentence, not the deck’s cut headline', () => {
    const card = describeCardFor(storyboard, 'change');
    const firstSentence = storyboard.scenes
      .find((scene) => scene.id === 'change')
      .narration.split('. ')[0];
    assert.ok(card.heading.startsWith(firstSentence));
    assert.ok(!card.heading.endsWith('…'));
    assert.equal(card.areDetailsOptional, true);
  });

  it('counts a story card’s details only when they are shown', () => {
    const card = describeCardFor(storyboard, 'change');
    assert.ok(countCardWords(card, true) > countCardWords(card, false));
  });

  it('tabulates the API requests before and after', () => {
    const card = describeCardFor(storyboard, 'configuration-api');
    assert.deepEqual(card.table.header, [
      'Request',
      'Call',
      'Before, base000',
      'After, 0ld0000',
    ]);
    assert.deepEqual(card.table.rows[0], {
      cells: [
        'Send what the card showed',
        'POST /api/nodes/{sim-pi}/configuration',
        '404 NOT_FOUND',
        '202',
      ],
      isGood: true,
    });
    assert.equal(card.table.rows[1].cells[3], '400, expected 409');
    assert.equal(card.table.rows[1].isGood, false);
  });

  it('shows each red-green spec red at the base and green at head', () => {
    const card = describeCardFor(storyboard, 'refused-send-proof');
    assert.equal(card.table.rows[0].cells[0], 'refusal.spec.ts');
    assert.equal(card.table.rows[0].isGood, true);
  });

  it('calls a safety proof proven only when the PR shows it ran', () => {
    const scene = {
      id: 'nothing-sent-unseen',
      act: 'Proof',
      layout: 'safety',
      onScreen: 'Nothing is sent that the operator did not see',
      narration: '',
      evidence: [],
      content: {
        invariant: 'A send carries exactly what the card showed.',
        provenBy: ['refusal.spec.ts', 'a bench run on taldain'],
        isProven: false,
        proofs: [
          { proof: 'refusal.spec.ts', shownBy: 'green at head' },
          { proof: 'a bench run on taldain', shownBy: null },
        ],
      },
    };
    assert.deepEqual(describeSceneCard(storyboard, scene).details, [
      'A send carries exactly what the card showed.',
      'Proven by refusal.spec.ts.',
      'To be proven by a bench run on taldain.',
    ]);
  });

  it('calls a failed safety proof failed, never to be proven (#275)', () => {
    const scene = {
      id: 'nothing-sent-unseen',
      act: 'Proof',
      layout: 'safety',
      onScreen: 'Nothing is sent that the operator did not see',
      narration: '',
      evidence: [],
      content: {
        invariant: 'A send carries exactly what the card showed.',
        provenBy: ['tools/sandbox/scenario.sh burner-will-not-light'],
        isProven: false,
        isFailed: true,
        proofs: [
          {
            proof: 'tools/sandbox/scenario.sh burner-will-not-light',
            shownBy: null,
            failedBy: 'burner-will-not-light fails at head, abc1234',
          },
        ],
      },
    };
    assert.deepEqual(describeSceneCard(storyboard, scene).details, [
      'A send carries exactly what the card showed.',
      'Failed: tools/sandbox/scenario.sh burner-will-not-light.',
    ]);
  });

  it('carries the verified scene’s review note onto its card', () => {
    const verified = storyboard.scenes.find((scene) => scene.id === 'verified');
    const card = describeSceneCard(storyboard, {
      ...verified,
      content: { ...verified.content, reviewNote: 'Review stopped at round 3' },
    });
    assert.ok(
      card.details.includes(
        'Review stopped at round 3. Its last findings were fixed, but no later round reviewed the fixes.',
      ),
    );
  });

  it('keeps the fullest verified card above its footer', () => {
    const verified = storyboard.scenes.find((scene) => scene.id === 'verified');
    const card = describeSceneCard(storyboard, {
      ...verified,
      content: {
        gate: 'GitHub’s gate check passed at c0cc8ac.',
        reviewNote: 'Review stopped at the round-3 cap',
        checks: [1, 2, 3, 4, 5, 6].map((checkNumber) => ({
          lead: `Check ${checkNumber}, frames checked by eye after extracting them with ffmpeg`,
          isBench: checkNumber === 1,
        })),
      },
    });
    assert.match(card.details.at(-1), /^And \d+ more on the PR\.$/);
    assertDetailsFit(card);
  });

  it('cuts each after-merge step at its first sentence and keeps the card above its footer', () => {
    const longStep =
      'Run the migration on elantris before restarting the server there. Then watch the broker reconnect every node within a minute of it.';
    const card = describeSceneCard(storyboard, {
      ...storyboard.scenes.find((scene) => scene.layout === 'next'),
      content: { steps: Array.from({ length: 5 }, () => longStep) },
    });
    assert.equal(
      card.details[0],
      'Run the migration on elantris before restarting the server there.',
    );
    assertDetailsFit(card);
  });

  it('keeps every detail when they all fit', () => {
    const details = ['The gate passed.', 'The bench run passed.'];
    assert.deepEqual(fitDetailsOnCard('A short heading', details), details);
  });

  it('opens on the PR’s title and ends on its link', () => {
    assert.equal(
      describeTitleCard(storyboard).heading,
      'Configure a node from its page',
    );
    assert.deepEqual(describeEndCard(storyboard).details, [
      'https://github.com/owner/repo/pull/270',
    ]);
  });

  it('escapes what it shows', () => {
    const card = {
      ...describeTitleCard(storyboard),
      heading: 'Refuses <script> & more',
    };
    const html = renderCardPage(card, false);
    assert.match(html, /Refuses &lt;script&gt; &amp; more/);
    assert.doesNotMatch(html, /<script>/);
  });

  it('leaves a story card’s details off the page when it is short of room', () => {
    const card = describeCardFor(storyboard, 'change');
    assert.doesNotMatch(renderCardPage(card, false), /class="detail"/);
    assert.match(renderCardPage(card, true), /class="detail"/);
  });

  it('draws an overlay on a clear page, with only what it is given', () => {
    const html = renderOverlayPage({
      label: 'Before · /nodes/sim-pi',
      staleNote: null,
    });
    assert.match(html, /background: transparent/);
    assert.match(html, /class="label">Before · \/nodes\/sim-pi</);
    assert.doesNotMatch(html, /class="overlay-stale"/);
  });
});

function assertDetailsFit(card) {
  const headingLines = Math.ceil(
    card.heading.length / CARD_SPACE.charactersPerHeadingLine,
  );
  const detailsTop =
    CARD_SPACE.headingTop +
    headingLines * CARD_SPACE.headingLinePixels +
    CARD_SPACE.headingGapPixels;
  const detailsBottom = card.details
    .map(measureDetailPixels)
    .reduce((bottom, pixels) => bottom + pixels, detailsTop);
  assert.ok(
    detailsBottom <= CARD_SPACE.detailsBottom,
    `details end at ${detailsBottom} px`,
  );
}

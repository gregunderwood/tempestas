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
  WALKTHROUGH_ITEM,
  buildInputs,
} from './storyboard-fixtures.mjs';

const BLOB_DESKTOP_BEFORE = '/_blob/1111';
const BLOB_POSTER = '/_blob/2222';
const BLOB_VIDEO = '/_blob/3333';

function buildStoryboardForDeck() {
  const inputs = buildInputs();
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

describe('the deck files', () => {
  const storyboard = buildStoryboardForDeck();
  const files = renderDeck(storyboard, {
    [`${MEDIA}/nodes-sim-pi-desktop-before.png`]: BLOB_DESKTOP_BEFORE,
    [WALKTHROUGH_ITEM.files.poster]: BLOB_POSTER,
    [WALKTHROUGH_ITEM.files.mp4]: BLOB_VIDEO,
  });
  const index = JSON.parse(files['project/deck.json']);

  it('writes an index in the Slides format, with the cover first and every scene after', () => {
    assert.equal(index.v, 5);
    assert.equal(index.lists, 'css');
    assert.deepEqual(index.format, { v: 1, shared: ['project/deck.css'] });
    assert.deepEqual(index.createdOnFiles, { v: 1, at: storyboard.builtAt });
    assert.equal(index.title, 'PR #270: Configure a node from its page');
    assert.deepEqual(index.order, [
      'cover',
      ...storyboard.scenes.map((scene) => scene.id),
    ]);
    assert.ok(files['project/deck.css'].includes('section {'));
  });

  it('opens one section per act, the first at the cover', () => {
    const sections = Object.values(index.sections);
    assert.equal(sections.length, 7);
    assert.equal(sections[0].start, 'cover');
    assert.equal(sections[2].start, 'pr-screenshots-nodes-sim-pi');
  });

  it('writes one section per slide file, its id the file name, notes in a last aside', () => {
    for (const slideId of index.order) {
      const html = files[`project/slides/${slideId}.html`];
      assert.equal(countMatches(html, /<section /g), 1, slideId);
      assert.ok(html.startsWith(`<section id="${slideId}"`), slideId);
      assert.match(html, /<aside>[^<]+<\/aside>\n<\/section>\n$/, slideId);
    }
  });

  it('shows an uploaded image by its asset url and a sized empty frame for one not uploaded', () => {
    const html = files['project/slides/pr-screenshots-nodes-sim-pi.html'];
    assert.ok(html.includes(`src="${BLOB_DESKTOP_BEFORE}"`));
    assert.match(
      html,
      /<img class="screenshot missing" alt="Not uploaded yet: \/nodes\/sim-pi at desktop width, after" style="width:\d+px;height:\d+px">/,
    );
    assert.ok(!html.includes('https://'));
  });

  it('plays the walkthrough on its poster and links to the player', () => {
    const html = files['project/slides/node-configuration.html'];
    assert.ok(html.includes(`src="${BLOB_POSTER}" data-video="${BLOB_VIDEO}"`));
    assert.ok(html.includes(`<a href="${WALKTHROUGH_ITEM.files.player}">`));
    assert.ok(html.includes('<li>0:40 Send and wait</li>'));
  });

  it('shows a video slide’s picture alone when the video is not uploaded', () => {
    const withoutVideo = renderDeck(storyboard, {
      [WALKTHROUGH_ITEM.files.poster]: BLOB_POSTER,
    });
    assert.ok(
      !withoutVideo['project/slides/node-configuration.html'].includes(
        'data-video',
      ),
    );
  });

  it('marks stale evidence in the footer', () => {
    assert.match(
      files['project/slides/configuration-api.html'],
      /configuration-api, captured at 0ld0000, older than head abc1234/,
    );
  });

  it('says evidence captured before head is current when nothing it shows changed since', () => {
    const inputs = buildInputs();
    const current = renderDeck(
      buildStoryboard({
        ...inputs,
        evidence: [API_ITEM],
        changedFilesSinceCapture: { [OLD_COMMIT]: ['docs/Showcase.md'] },
      }),
      {},
    );
    assert.match(
      current['project/slides/configuration-api.html'],
      /configuration-api, captured at 0ld0000; nothing it shows has changed since/,
    );
  });

  it('heads a proof the PR does not show yet as planned', () => {
    const safety = files['project/slides/nothing-sent-unseen.html'];
    assert.match(safety, /<h3 class="list-title">Planned proof<\/h3>/);
    assert.match(
      safety,
      /node-configurations.service.spec.ts <span class="proof-status">\(not shown on the PR yet\)/,
    );
  });

  it('cites the GitHub gate check on the verified slide', () => {
    assert.match(
      files['project/slides/verified.html'],
      /GitHub gate check at abc1234 · Verified locally/,
    );
  });

  it('gives a statement slide its class once', () => {
    assert.match(
      files['project/slides/problem.html'],
      /<section id="problem" class="statement dark"/,
    );
  });

  it('says an unexpected status in the API table', () => {
    assert.ok(
      files['project/slides/configuration-api.html'].includes(
        '<td>400, expected 409</td>',
      ),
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

describe('slides edited in the narration step', () => {
  function renderEdited(editScenes) {
    const storyboard = structuredClone(buildStoryboardForDeck());
    editScenes?.(storyboard);
    return renderDeck(storyboard, {
      'media/nodes-sim-pi-card.png': '/_blob/4444',
    });
  }

  it('shows a crop the narration step points at, beside the phone shot', () => {
    const files = renderEdited((storyboard) => {
      storyboard.scenes.find(
        (scene) => scene.id === 'pr-screenshots-nodes-sim-pi',
      ).content.focus = {
        url: 'media/nodes-sim-pi-card.png',
        alt: 'The Configuration card',
        label: 'After: the Configuration card',
      };
    });
    const slide = files['project/slides/pr-screenshots-nodes-sim-pi.html'];
    assert.match(slide, /After: the Configuration card/);
    assert.match(slide, /src="\/_blob\/4444"/);
    assert.equal(countMatches(slide, /<img /g), 2);
  });

  it('ends a long finding at a sentence', () => {
    const files = renderEdited((storyboard) => {
      const [finding] = storyboard.scenes.find((scene) => scene.id === 'review')
        .content.findings;
      finding.fix =
        'The card now reads the revision from the node state. It also refetches every send whenever the socket brings a new outcome, so a stale list never shows after a reconnect or a reload of the page.';
    });
    assert.match(
      files['project/slides/review.html'],
      /<b>Fixed:<\/b> The card now reads the revision from the node state\.<\/p>/,
    );
  });

  it('says on the cover where the story came from', () => {
    const withPlan = renderEdited();
    assert.match(
      withPlan['project/slides/cover.html'],
      /from the showcase plan on #244 and the evidence/,
    );
    const withoutPlan = renderEdited((storyboard) => {
      storyboard.issue = null;
    });
    assert.match(
      withoutPlan['project/slides/cover.html'],
      /from the PR body and the evidence/,
    );
  });

  it('says a review stopped at the cap, and links the gate run', () => {
    const files = renderEdited((storyboard) => {
      storyboard.scenes.find(
        (scene) => scene.id === 'verified',
      ).content.reviewNote = 'Review stopped at the round-3 cap';
    });
    const slide = files['project/slides/verified.html'];
    assert.match(slide, /<b>Review stopped at the round-3 cap\.<\/b>/);
    assert.match(
      slide,
      /<a href="https:\/\/github.com\/owner\/repo\/actions\/runs\/1\/job\/2">See the run<\/a>/,
    );
  });
});

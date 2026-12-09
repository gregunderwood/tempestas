import {
  ACTS,
  ISSUE_RELATIONS,
  findWordyScenes,
  ON_SCREEN_WORDS_AT_MOST,
  describeExchangeStatus,
  shortenCommit,
} from './storyboard.mjs';
import { limitToSentences } from './markdown-text.mjs';
import { ANSWER_LABELS, UNANSWERED_TEXT } from './review-rounds.mjs';
import { formatClock } from './walkthrough-media.mjs';
import {
  DECK_PAGE_FILE,
  DECK_STYLESHEET_FILE,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  renderDeckPage,
} from './deck-player.mjs';

const COVER_SLIDE_ID = 'cover';

const FINDING_WORDS_AT_MOST = 28;
const STALE_NOTE = 'older than head';
const UNCHANGED_NOTE = 'nothing it shows has changed since';

const IMAGE_BOXES = {
  desktopPair: { width: 560, height: 500 },
  phonePair: { width: 200, height: 500 },
  desktopAlone: { width: 960, height: 560 },
  phoneAlone: { width: 300, height: 560 },
  video: { width: 996, height: 560 },
  focus: { width: 1240, height: 560 },
  terminalStill: { width: 560, height: 315 },
};

const SLIDE_RENDERERS = {
  statement: renderStatementBody,
  screenshots: renderScreenshotsBody,
  walkthrough: renderWalkthroughBody,
  chapter: renderChapterBody,
  terminal: renderTerminalBody,
  'api-examples': renderApiBody,
  'red-green': renderRedGreenBody,
  safety: renderSafetyBody,
  verified: renderVerifiedBody,
  review: renderReviewBody,
  next: renderNextBody,
};

const STATEMENT_CLASSES = {
  [ACTS.problem]: 'dark',
  [ACTS.change]: 'accent',
};

// narrationClips maps a scene id to its voiced clip, relative to the deck page.
export function renderDeck(storyboard, { narrationClips = {} } = {}) {
  assertOnScreenWordLimit(storyboard);
  const slides = [
    renderCover(storyboard),
    ...storyboard.scenes.map((scene) =>
      renderSceneSlide(storyboard, scene, narrationClips[scene.id]),
    ),
  ];
  return {
    [DECK_PAGE_FILE]: renderDeckPage({
      title: escapeHtml(describeDeckTitle(storyboard)),
      slides,
      isNarrated: Object.keys(narrationClips).length > 0,
    }),
    [DECK_STYLESHEET_FILE]: DECK_CSS,
  };
}

function describeDeckTitle(storyboard) {
  return `PR #${storyboard.pullRequest}: ${storyboard.title}`;
}

function assertOnScreenWordLimit(storyboard) {
  const wordyScenes = findWordyScenes(storyboard);
  if (wordyScenes.length === 0) return;
  throw new Error(
    `these scenes have more than ${ON_SCREEN_WORDS_AT_MOST} words on screen: ${wordyScenes.map((scene) => scene.id).join(', ')}`,
  );
}

export function listDeckMedia(storyboard) {
  const media = storyboard.scenes.flatMap(listSceneMedia);
  const seenUrls = new Set();
  return media.filter(({ url }) => {
    if (!url || seenUrls.has(url)) return false;
    seenUrls.add(url);
    return true;
  });
}

function listSceneMedia(scene) {
  const { content } = scene;
  if (scene.layout === 'screenshots') {
    return [
      content.desktop.before,
      content.phone.before,
      content.desktop.after,
      content.phone.after,
    ].map(describeImage);
  }
  if (scene.layout === 'walkthrough') {
    return [
      describeImage(content.picture),
      { url: content.video, role: 'video' },
    ];
  }
  if (scene.layout === 'chapter') return [describeImage(content.still)];
  if (scene.layout === 'terminal') {
    return [
      describeImage(content.picture),
      { url: content.video, role: 'video' },
    ];
  }
  return [];
}

function describeImage(url) {
  return { url, role: 'image' };
}

function renderCover(storyboard) {
  const issueLink = storyboard.issue
    ? ` · ${storyboard.issueRelation ?? ISSUE_RELATIONS.closes} #${storyboard.issue}`
    : '';
  return renderSection({
    id: COVER_SLIDE_ID,
    classes: 'cover',
    body: [
      `<p class="eyebrow">PR #${storyboard.pullRequest}${issueLink}</p>`,
      `<h1 class="cover-title">${escapeHtml(storyboard.title)}</h1>`,
      `<p class="cover-meta">For ${escapeHtml(storyboard.audience)} · head ${shortenCommit(storyboard.head)}</p>`,
    ],
    footer: null,
    notes: describeCoverNotes(storyboard),
  });
}

function describeCoverNotes(storyboard) {
  const sentences = [
    `PR #${storyboard.pullRequest}, ${storyboard.title}. ${storyboard.scenes.length} slides follow, for ${storyboard.audience}, from ${storyboard.issue ? `the showcase plan on #${storyboard.issue}` : 'the PR body'} and the evidence on the PR.`,
  ];
  if (storyboard.stale.length > 0) {
    sentences.push(
      `Changed since capture and not yet recaptured: ${storyboard.stale.map((item) => item.id).join(', ')}.`,
    );
  }
  if (storyboard.leftOut.length > 0) {
    sentences.push(
      `Planned but left out, because nothing captured it: ${storyboard.leftOut.map((item) => `${item.id} (${item.reason})`).join('; ')}.`,
    );
  }
  return sentences.join(' ');
}

function renderSceneSlide(storyboard, scene, narrationClip) {
  const { classes = '', eyebrow, body } = SLIDE_RENDERERS[scene.layout](scene);
  return renderSection({
    id: scene.id,
    classes: `${scene.layout} ${classes}`.trim(),
    body: [
      `<p class="eyebrow">${escapeHtml(eyebrow ?? scene.act)}</p>`,
      `<h2 class="headline">${escapeHtml(scene.onScreen)}</h2>`,
      ...body,
    ],
    footer: describeFooter(storyboard, scene),
    notes: scene.narration,
    narrationClip,
  });
}

function renderSection({ id, classes, body, footer, notes, narrationClip }) {
  const narrationAttribute = narrationClip
    ? ` data-narration="${escapeAttribute(narrationClip)}"`
    : '';
  return [
    `<section id="${id}" class="${classes}"${narrationAttribute}>`,
    ...body,
    ...(footer ? [`<p class="footer">${escapeHtml(footer)}</p>`] : []),
    `<aside>${escapeHtml(notes)}</aside>`,
    '</section>',
    '',
  ].join('\n');
}

function describeFooter(storyboard, scene) {
  const sources = scene.evidence.map((reference) =>
    describeSource(storyboard, reference),
  );
  return [`PR #${storyboard.pullRequest}`, ...new Set(sources)].join(' · ');
}

function describeSource(storyboard, reference) {
  if (reference.kind === 'plan') return `showcase plan, #${reference.issue}`;
  if (reference.kind === 'safety')
    return `safety, from the plan on #${reference.issue}`;
  if (reference.kind === 'pull-request') return reference.section;
  if (reference.kind === 'gate')
    return `GitHub gate check at ${shortenCommit(reference.commit)}`;
  if (reference.kind === 'review') return reference.id.replaceAll('-', ' ');
  const captured = reference.commit
    ? `captured at ${shortenCommit(reference.commit)}`
    : 'commit unknown';
  return `${reference.id}, ${captured}${describeFreshnessNote(storyboard, reference)}`;
}

function describeFreshnessNote(storyboard, reference) {
  if (reference.isStale)
    return `, ${STALE_NOTE} ${shortenCommit(storyboard.head)}`;
  if (reference.commit && reference.isCapturedAtHead === false)
    return `; ${UNCHANGED_NOTE}`;
  return '';
}

function renderStatementBody(scene) {
  return {
    classes: STATEMENT_CLASSES[scene.act] ?? '',
    body: [],
  };
}

function renderScreenshotsBody(scene) {
  const { content } = scene;
  if (content.focus) return renderFocusedScreenshot(content);
  if (!content.hasBefore) {
    return {
      body: [
        '<div class="shot-row">',
        renderShotSide('Now', content, 'after', 'Alone'),
        '</div>',
      ],
    };
  }
  return {
    body: [
      '<div class="shot-row">',
      renderShotSide('Before', content, 'before', 'Pair'),
      renderShotSide('After', content, 'after', 'Pair'),
      '</div>',
    ],
  };
}

// A full-page shot shrunk to a slide is unreadable, so the narration step can point at a crop of the part that matters.
function renderFocusedScreenshot(content) {
  return {
    body: [
      '<div class="shot-row">',
      '<div class="shot-side after">',
      `<p class="side-label">${escapeHtml(content.focus.label)}</p>`,
      '<div class="shot-frames">',
      renderImage({
        url: content.focus.url,
        alt: content.focus.alt,
        box: IMAGE_BOXES.focus,
        classes: 'screenshot',
      }),
      renderImage({
        url: content.phone.after,
        alt: `${content.page} at phone width, after`,
        box: IMAGE_BOXES.phoneAlone,
        classes: 'screenshot',
      }),
      '</div>',
      '</div>',
      '</div>',
    ],
  };
}

function renderShotSide(label, content, side, boxSize) {
  const pageName = content.page;
  return [
    `<div class="shot-side ${side}">`,
    `<p class="side-label">${label}</p>`,
    '<div class="shot-frames">',
    renderImage({
      url: content.desktop[side],
      alt: `${pageName} at desktop width, ${side}`,
      box: IMAGE_BOXES[`desktop${boxSize}`],
      classes: 'screenshot',
    }),
    renderImage({
      url: content.phone[side],
      alt: `${pageName} at phone width, ${side}`,
      box: IMAGE_BOXES[`phone${boxSize}`],
      classes: 'screenshot',
    }),
    '</div>',
    '</div>',
  ].join('\n');
}

function renderWalkthroughBody(scene) {
  const { content } = scene;
  const chapterLines = content.chapters.map(
    (chapter) =>
      `<li>${formatClock(chapter.seconds)} ${escapeHtml(chapter.title)}</li>`,
  );
  return {
    body: [
      '<div class="media-row">',
      renderVideo({
        url: content.video,
        poster: content.picture,
        alt: scene.onScreen,
        box: IMAGE_BOXES.video,
        classes: 'video-frame',
      }),
      '<div class="media-side">',
      ...(chapterLines.length > 0
        ? ['<ol class="chapters">', ...chapterLines, '</ol>']
        : []),
      renderPlayerLink(content.player),
      '</div>',
      '</div>',
    ],
  };
}

function renderChapterBody(scene) {
  const { content } = scene;
  return {
    eyebrow: `${scene.act} · chapter ${content.number} of ${content.count} · from ${formatClock(content.startsAt)}`,
    body: [
      '<div class="media-row">',
      renderImage({
        url: content.still,
        alt: `${content.title}, from the walkthrough`,
        box: IMAGE_BOXES.video,
        classes: 'video-frame',
      }),
      '<div class="media-side">',
      renderPlayerLink(content.player),
      '</div>',
      '</div>',
    ],
  };
}

// The video when there is one, else the still beside the end of the transcript.
function renderTerminalBody(scene) {
  const { content } = scene;
  if (!content.video) {
    return {
      body: [
        '<div class="media-row">',
        renderImage({
          url: content.picture,
          alt: scene.onScreen,
          box: IMAGE_BOXES.terminalStill,
          classes: 'video-frame',
        }),
        `<pre class="transcript">${escapeHtml(content.transcript)}</pre>`,
        '</div>',
      ],
    };
  }
  return {
    body: [
      '<div class="media-row">',
      renderVideo({
        url: content.video,
        poster: content.picture,
        alt: scene.onScreen,
        box: IMAGE_BOXES.video,
        classes: 'video-frame',
      }),
      '<div class="media-side">',
      content.command
        ? `<p class="command">$ ${escapeHtml(content.command)}</p>`
        : '',
      describeTerminalOutcome(content),
      renderPlayerLink(content.player),
      '</div>',
      '</div>',
    ],
  };
}

function describeTerminalOutcome(content) {
  const facts = [
    content.exitCode === null ? '' : `Exited ${content.exitCode}`,
    content.maskedCredentials.length > 0
      ? `${content.maskedCredentials.join(', ')} masked`
      : '',
  ].filter(Boolean);
  if (facts.length === 0) return '';
  return `<p class="side-fact">${escapeHtml(facts.join(' · '))}</p>`;
}

function renderPlayerLink(playerUrl) {
  if (!playerUrl) return '';
  return `<p class="side-note"><a href="${escapeAttribute(playerUrl)}">Watch it in the player</a></p>`;
}

function renderApiBody(scene) {
  const { content } = scene;
  const rows = content.requests.map((request) =>
    renderRow([
      escapeHtml(request.name),
      `${request.method} ${escapeHtml(request.path)}`,
      describeStatus(request.before),
      describeAfterStatus(request),
    ]),
  );
  return {
    body: [
      '<table class="evidence-table api-table">',
      renderRow(
        [
          'Request',
          'Call',
          `Before, ${shortenCommit(content.base)}`,
          `After, ${shortenCommit(content.head)}`,
        ],
        'th',
      ),
      ...rows,
      '</table>',
    ],
  };
}

function describeAfterStatus(request) {
  const status = describeStatus(request.after);
  if (request.isAsExpected) return status;
  return `${status}, expected ${request.expectStatus}`;
}

function describeStatus(exchange) {
  return escapeHtml(describeExchangeStatus(exchange));
}

function renderRedGreenBody(scene) {
  const { content } = scene;
  return {
    body: [
      '<table class="evidence-table">',
      renderRow(
        [
          'Spec',
          `At the base, ${shortenCommit(content.base)}`,
          `At head, ${shortenCommit(content.head)}`,
        ],
        'th',
      ),
      ...content.specs.map((spec) =>
        renderRow([
          escapeHtml(spec.spec.split('/').at(-1)),
          escapeHtml(spec.base),
          escapeHtml(spec.head),
        ]),
      ),
      '</table>',
    ],
  };
}

function renderSafetyBody(scene) {
  const { content } = scene;
  return {
    body: [
      `<div class="card invariant"><p class="invariant-text">${escapeHtml(content.invariant)}</p></div>`,
      `<h3 class="list-title">${describeProofsTitle(content)}</h3>`,
      '<ul class="plain-list">',
      ...content.proofs.map(renderProof),
      '</ul>',
    ],
  };
}

function describeProofsTitle(content) {
  if (content.isFailed) return 'Proof failed';
  return content.isProven ? 'Proven by' : 'Planned proof';
}

function renderProof({ proof, shownBy, failedBy }) {
  if (failedBy)
    return `<li class="failed-proof">${escapeHtml(proof)} <span class="proof-status">(failed: ${escapeHtml(failedBy)})</span></li>`;
  const status = shownBy ?? 'not shown on the PR yet';
  return `<li>${escapeHtml(proof)} <span class="proof-status">(${escapeHtml(status)})</span></li>`;
}

function renderVerifiedBody(scene) {
  const { content } = scene;
  return {
    body: [
      ...(content.gate
        ? [
            `<div class="card gate"><p class="gate-text"><b>The gate.</b> ${escapeHtml(content.gate)}${content.gateUrl ? ` <a href="${escapeAttribute(content.gateUrl)}">See the run</a>` : ''}</p></div>`,
          ]
        : []),
      ...(content.reviewNote
        ? [
            `<div class="card review-note"><p class="gate-text"><b>${escapeHtml(content.reviewNote)}.</b> Its last findings were fixed, but no later round reviewed the fixes.</p></div>`,
          ]
        : []),
      '<ul class="plain-list">',
      ...content.checks.map(
        (check) =>
          `<li>${escapeHtml(check.lead)}${check.isBench ? ' <b>(bench run)</b>' : ''}</li>`,
      ),
      '</ul>',
    ],
  };
}

function renderReviewBody(scene) {
  const { content } = scene;
  const part =
    content.partCount > 1 ? ` · ${content.part} of ${content.partCount}` : '';
  return {
    eyebrow: `${scene.act}${part}`,
    body: [
      '<div class="finding-row">',
      ...content.findings.map(renderFindingCard),
      '</div>',
    ],
  };
}

function renderFindingCard(finding) {
  return [
    `<div class="card finding ${finding.rating}">`,
    `<p class="rating">Round ${finding.round}, ${finding.rating}</p>`,
    `<h3 class="finding-where">${escapeHtml(finding.location?.split('/').at(-1) ?? 'the PR')}</h3>`,
    `<p class="finding-problem">${escapeHtml(limitToSentences(finding.problem, FINDING_WORDS_AT_MOST))}</p>`,
    renderFindingAnswer(finding),
    '</div>',
  ].join('\n');
}

function renderFindingAnswer(finding) {
  const label = ANSWER_LABELS[finding.outcome];
  if (!label) return `<p class="finding-fix">${UNANSWERED_TEXT}</p>`;
  return `<p class="finding-fix"><b>${label}:</b> ${escapeHtml(limitToSentences(finding.fix, FINDING_WORDS_AT_MOST))}</p>`;
}

function renderNextBody(scene) {
  return {
    body: [
      '<ul class="plain-list next-steps">',
      ...scene.content.steps.map((step) => `<li>${escapeHtml(step)}</li>`),
      '</ul>',
    ],
  };
}

function renderImage({ url, alt, box, classes }) {
  if (!url) return '';
  return `<img class="${classes}" src="${escapeAttribute(url)}" alt="${escapeAttribute(alt)}" style="${describeBoxSize(box)}">`;
}

function renderVideo({ url, poster, alt, box, classes }) {
  if (!url) return renderImage({ url: poster, alt, box, classes });
  const posterAttribute = poster ? ` poster="${escapeAttribute(poster)}"` : '';
  return `<video class="${classes}" src="${escapeAttribute(url)}"${posterAttribute} controls playsinline preload="none" aria-label="${escapeAttribute(alt)}" style="${describeBoxSize(box)}"></video>`;
}

function describeBoxSize(box) {
  return `width:${box.width}px;height:${box.height}px`;
}

function renderRow(cells, cellTag = 'td') {
  const rowClass = cellTag === 'th' ? ' class="header-row"' : '';
  return `<tr${rowClass}>${cells.map((cell) => `<${cellTag}>${cell}</${cellTag}>`).join('')}</tr>`;
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeAttribute(text) {
  return escapeHtml(text).replaceAll('"', '&quot;');
}

const DECK_CSS = `:root {
  --ink: #15212b;
  --paper: #f5f3ee;
  --paper-deep: #e8e4d9;
  --accent: #2b64c8;
  --accent-light: #dbe6f8;
  --warm: #b4561a;
  --muted: #4b5663;
  --muted-on-dark: #b8c4cf;
  --line: #cbc5b8;
}

h1,
h2,
h3,
p,
ul,
ol {
  margin: 0;
}

section {
  position: relative;
  width: ${SLIDE_WIDTH}px;
  height: ${SLIDE_HEIGHT}px;
  overflow: hidden;
  box-sizing: border-box;
  font-family: 'Inter', Arial, sans-serif;
  padding: 128px 128px 160px;
  background: var(--paper);
  color: var(--ink);
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.eyebrow {
  font-family: 'Space Grotesk', Arial, sans-serif;
  font-size: 24px;
  font-weight: 600;
  letter-spacing: 2px;
  text-transform: uppercase;
  color: var(--accent);
}

.headline {
  font-family: 'Space Grotesk', Arial, sans-serif;
  font-size: 56px;
  font-weight: 600;
  line-height: 1.1;
  max-width: 1500px;
}

.footer {
  position: absolute;
  left: 128px;
  bottom: 64px;
  width: 1664px;
  font-size: 24px;
  color: var(--muted);
}

.cover {
  background: var(--ink);
  color: var(--paper);
  justify-content: center;
}

.cover .eyebrow {
  color: var(--muted-on-dark);
}

.cover-title {
  font-family: 'Space Grotesk', Arial, sans-serif;
  font-size: 96px;
  font-weight: 600;
  line-height: 1.05;
  max-width: 1600px;
}

.cover-meta {
  font-size: 32px;
  color: var(--muted-on-dark);
}

.statement {
  justify-content: center;
}

.statement .headline {
  font-size: 80px;
  line-height: 1.1;
}

.statement.dark {
  background: var(--ink);
  color: var(--paper);
}

.statement.dark .eyebrow,
.statement.dark .footer {
  color: var(--muted-on-dark);
}

.statement.accent {
  background: var(--accent);
  color: var(--paper);
}

.statement.accent .eyebrow,
.statement.accent .footer {
  color: var(--accent-light);
}

.shot-row,
.media-row,
.finding-row {
  display: flex;
  flex-direction: row;
  gap: 48px;
  align-items: flex-start;
}

.shot-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.shot-frames {
  display: flex;
  flex-direction: row;
  gap: 24px;
  align-items: flex-start;
}

.side-label {
  font-family: 'Space Grotesk', Arial, sans-serif;
  font-size: 28px;
  font-weight: 600;
  color: var(--muted);
}

.shot-side.after .side-label {
  color: var(--accent);
}

.screenshot,
.video-frame {
  object-fit: contain;
  background: var(--paper-deep);
  border: 2px solid var(--line);
  border-radius: 8px;
}

.media-side {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 520px;
}

.chapters {
  font-size: 28px;
  line-height: 1.5;
  color: var(--muted);
}

.side-note {
  font-size: 28px;
  color: var(--accent);
}

.side-fact {
  font-size: 28px;
  color: var(--muted);
}

.command,
.transcript {
  font-family: 'JetBrains Mono', 'Courier New', monospace;
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.command {
  font-size: 26px;
  line-height: 1.35;
}

.transcript {
  flex: 1;
  max-height: 560px;
  overflow: hidden;
  font-size: 18px;
  line-height: 1.35;
  background: var(--ink);
  color: var(--paper);
  border-radius: 8px;
  padding: 24px;
}

.evidence-table {
  font-family: 'Inter', Arial, sans-serif;
  font-size: 24px;
  color: var(--ink);
  width: 1664px;
}

.evidence-table th,
.evidence-table td {
  text-align: left;
  padding: 12px 16px;
}

.header-row {
  background: var(--paper-deep);
}

.card {
  background: var(--paper-deep);
  border-radius: 16px;
  padding: 32px 40px;
}

.invariant-text {
  font-family: 'Space Grotesk', Arial, sans-serif;
  font-size: 36px;
  line-height: 1.3;
}

.gate-text {
  font-size: 32px;
  line-height: 1.35;
}

.list-title {
  font-family: 'Space Grotesk', Arial, sans-serif;
  font-size: 32px;
  font-weight: 600;
}

.plain-list {
  font-size: 30px;
  line-height: 1.45;
  color: var(--ink);
}

.next-steps {
  font-size: 34px;
}

.proof-status {
  color: var(--muted);
}

.failed-proof,
.failed-proof .proof-status {
  color: var(--warm);
  font-weight: 600;
}

.finding {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 522px;
  box-sizing: border-box;
}

.rating {
  font-family: 'Space Grotesk', Arial, sans-serif;
  font-size: 24px;
  font-weight: 600;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--accent);
}

.finding.blocking .rating {
  color: var(--warm);
}

.finding-where {
  font-family: 'JetBrains Mono', 'Courier New', monospace;
  font-size: 26px;
  font-weight: 600;
}

.finding-problem,
.finding-fix {
  font-size: 26px;
  line-height: 1.35;
}

.finding-fix {
  color: var(--muted);
}
`;

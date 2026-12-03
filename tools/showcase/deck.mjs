import {
  ACTS,
  findWordyScenes,
  ON_SCREEN_WORDS_AT_MOST,
  describeExchangeStatus,
  shortenCommit,
} from './storyboard.mjs';
import { limitToSentences } from './markdown-text.mjs';
import { formatClock } from './walkthrough-media.mjs';

export const DECK_FILES_FOLDER = 'project';
export const SLIDE_VIDEO_BYTES_AT_MOST = 20 * 1024 * 1024;
export const COVER_SLIDE_ID = 'cover';

const DECK_INDEX_VERSION = 5;
const FINDING_WORDS_AT_MOST = 28;
const STALE_NOTE = 'older than head';
const UNCHANGED_NOTE = 'nothing it shows has changed since';

const FACES = {
  'space-grotesk': {
    family: 'Space Grotesk',
    href: 'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400..700&display=swap',
  },
  inter: {
    family: 'Inter',
    href: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap',
  },
  'jetbrains-mono': {
    family: 'JetBrains Mono',
    href: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600&display=swap',
  },
};

const ACT_DESCRIPTIONS = {
  [ACTS.problem]: 'What hurt before this change.',
  [ACTS.change]: 'What the change does, and why it matters.',
  [ACTS.seeIt]: 'The change on screen, before and after.',
  [ACTS.underTheHood]: 'What the API answers, before and after.',
  [ACTS.proof]: 'Why it can be trusted: the gate, the specs and the runs.',
  [ACTS.hardened]: 'What review found, and how each finding was fixed.',
  [ACTS.next]: 'What happens after merge.',
};

const IMAGE_BOXES = {
  desktopPair: { width: 560, height: 500 },
  phonePair: { width: 200, height: 500 },
  desktopAlone: { width: 960, height: 560 },
  phoneAlone: { width: 300, height: 560 },
  video: { width: 996, height: 560 },
  focus: { width: 1240, height: 560 },
};

const SLIDE_RENDERERS = {
  statement: renderStatementBody,
  screenshots: renderScreenshotsBody,
  walkthrough: renderWalkthroughBody,
  chapter: renderChapterBody,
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

export function renderDeck(storyboard, assetUrls = {}) {
  assertOnScreenWordLimit(storyboard);
  const deck = { storyboard, assetUrls };
  const slides = [
    { id: COVER_SLIDE_ID, html: renderCover(storyboard) },
    ...storyboard.scenes.map((scene) => ({
      id: scene.id,
      html: renderSceneSlide(deck, scene),
    })),
  ];
  return {
    [`${DECK_FILES_FOLDER}/deck.json`]: renderDeckIndex(storyboard, slides),
    [`${DECK_FILES_FOLDER}/deck.css`]: DECK_CSS,
    ...Object.fromEntries(
      slides.map((slide) => [
        `${DECK_FILES_FOLDER}/slides/${slide.id}.html`,
        slide.html,
      ]),
    ),
  };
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
  return [];
}

function describeImage(url) {
  return { url, role: 'image' };
}

function renderDeckIndex(storyboard, slides) {
  return (
    JSON.stringify(
      {
        v: DECK_INDEX_VERSION,
        createdOnFiles: { v: 1, at: storyboard.builtAt },
        lists: 'css',
        format: { v: 1, shared: [`${DECK_FILES_FOLDER}/deck.css`] },
        title: `PR #${storyboard.pullRequest}: ${storyboard.title}`,
        cover: COVER_SLIDE_ID,
        order: slides.map((slide) => slide.id),
        sections: buildSections(storyboard),
        faces: FACES,
        designSystems: [],
      },
      null,
      2,
    ) + '\n'
  );
}

function buildSections(storyboard) {
  const sections = {};
  for (const scene of storyboard.scenes) {
    if (Object.values(sections).some((section) => section.act === scene.act)) {
      continue;
    }
    const isFirst = Object.keys(sections).length === 0;
    sections[`s${Object.keys(sections).length + 1}`] = {
      act: scene.act,
      description: ACT_DESCRIPTIONS[scene.act],
      start: isFirst ? COVER_SLIDE_ID : scene.id,
    };
  }
  return Object.fromEntries(
    Object.entries(sections).map(([key, { description, start }]) => [
      key,
      { description, start },
    ]),
  );
}

function renderCover(storyboard) {
  const closes = storyboard.issue ? ` · closes #${storyboard.issue}` : '';
  return renderSection({
    id: COVER_SLIDE_ID,
    classes: 'cover',
    body: [
      `<p class="eyebrow">PR #${storyboard.pullRequest}${closes}</p>`,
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

function renderSceneSlide(deck, scene) {
  const {
    classes = '',
    eyebrow,
    body,
  } = SLIDE_RENDERERS[scene.layout](deck, scene);
  return renderSection({
    id: scene.id,
    classes: `${scene.layout} ${classes}`.trim(),
    body: [
      `<p class="eyebrow">${escapeHtml(eyebrow ?? scene.act)}</p>`,
      `<h2 class="headline">${escapeHtml(scene.onScreen)}</h2>`,
      ...body,
    ],
    footer: describeFooter(deck.storyboard, scene),
    notes: scene.narration,
  });
}

function renderSection({ id, classes, body, footer, notes }) {
  return [
    `<section id="${id}" class="${classes}" data-transition="fade">`,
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

function renderStatementBody(deck, scene) {
  return {
    classes: STATEMENT_CLASSES[scene.act] ?? '',
    body: [],
  };
}

function renderScreenshotsBody(deck, scene) {
  const { content } = scene;
  if (content.focus) return renderFocusedScreenshot(deck, content);
  if (!content.hasBefore) {
    return {
      body: [
        '<div class="shot-row">',
        renderShotSide(deck, 'Now', content, 'after', 'Alone'),
        '</div>',
      ],
    };
  }
  return {
    body: [
      '<div class="shot-row">',
      renderShotSide(deck, 'Before', content, 'before', 'Pair'),
      renderShotSide(deck, 'After', content, 'after', 'Pair'),
      '</div>',
    ],
  };
}

// A full-page shot shrunk to a slide is unreadable, so the narration step can point at a crop of the part that matters.
function renderFocusedScreenshot(deck, content) {
  return {
    body: [
      '<div class="shot-row">',
      '<div class="shot-side after">',
      `<p class="side-label">${escapeHtml(content.focus.label)}</p>`,
      '<div class="shot-frames">',
      renderImage(deck, {
        url: content.focus.url,
        alt: content.focus.alt,
        box: IMAGE_BOXES.focus,
        classes: 'screenshot',
      }),
      renderImage(deck, {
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

function renderShotSide(deck, label, content, side, boxSize) {
  const pageName = content.page;
  return [
    `<div class="shot-side ${side}">`,
    `<p class="side-label">${label}</p>`,
    '<div class="shot-frames">',
    renderImage(deck, {
      url: content.desktop[side],
      alt: `${pageName} at desktop width, ${side}`,
      box: IMAGE_BOXES[`desktop${boxSize}`],
      classes: 'screenshot',
    }),
    renderImage(deck, {
      url: content.phone[side],
      alt: `${pageName} at phone width, ${side}`,
      box: IMAGE_BOXES[`phone${boxSize}`],
      classes: 'screenshot',
    }),
    '</div>',
    '</div>',
  ].join('\n');
}

function renderWalkthroughBody(deck, scene) {
  const { content } = scene;
  const chapterLines = content.chapters.map(
    (chapter) =>
      `<li>${formatClock(chapter.seconds)} ${escapeHtml(chapter.title)}</li>`,
  );
  return {
    body: [
      '<div class="media-row">',
      renderImage(deck, {
        url: content.picture,
        video: content.video,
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

function renderChapterBody(deck, scene) {
  const { content } = scene;
  return {
    eyebrow: `${scene.act} · chapter ${content.number} of ${content.count} · from ${formatClock(content.startsAt)}`,
    body: [
      '<div class="media-row">',
      renderImage(deck, {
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

function renderPlayerLink(playerUrl) {
  if (!playerUrl) return '';
  return `<p class="side-note"><a href="${escapeAttribute(playerUrl)}">Watch it in the player</a></p>`;
}

function renderApiBody(deck, scene) {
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

function renderRedGreenBody(deck, scene) {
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

function renderSafetyBody(deck, scene) {
  const { content } = scene;
  return {
    body: [
      `<div class="card invariant"><p class="invariant-text">${escapeHtml(content.invariant)}</p></div>`,
      `<h3 class="list-title">${content.isProven ? 'Proven by' : 'Planned proof'}</h3>`,
      '<ul class="plain-list">',
      ...content.proofs.map(renderProof),
      '</ul>',
    ],
  };
}

function renderProof({ proof, shownBy }) {
  const status = shownBy ?? 'not shown on the PR yet';
  return `<li>${escapeHtml(proof)} <span class="proof-status">(${escapeHtml(status)})</span></li>`;
}

function renderVerifiedBody(deck, scene) {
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

function renderReviewBody(deck, scene) {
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
  const answerLabel = { fixed: 'Fixed', declined: 'Declined' }[finding.outcome];
  const answer = answerLabel
    ? `<p class="finding-fix"><b>${answerLabel}:</b> ${escapeHtml(limitToSentences(finding.fix, FINDING_WORDS_AT_MOST))}</p>`
    : '<p class="finding-fix">The answer is not on the PR.</p>';
  return [
    `<div class="card finding ${finding.rating}">`,
    `<p class="rating">Round ${finding.round}, ${finding.rating}</p>`,
    `<h3 class="finding-where">${escapeHtml(finding.location?.split('/').at(-1) ?? 'the PR')}</h3>`,
    `<p class="finding-problem">${escapeHtml(limitToSentences(finding.problem, FINDING_WORDS_AT_MOST))}</p>`,
    answer,
    '</div>',
  ].join('\n');
}

function renderNextBody(deck, scene) {
  return {
    body: [
      '<ul class="plain-list next-steps">',
      ...scene.content.steps.map((step) => `<li>${escapeHtml(step)}</li>`),
      '</ul>',
    ],
  };
}

function renderImage(deck, { url, video, alt, box, classes }) {
  const size = `width:${box.width}px;height:${box.height}px`;
  const assetUrl = deck.assetUrls[url];
  if (!assetUrl) {
    return `<img class="${classes} missing" alt="${escapeAttribute(`Not uploaded yet: ${alt}`)}" style="${size}">`;
  }
  const videoAssetUrl = video ? deck.assetUrls[video] : undefined;
  const videoAttribute = videoAssetUrl
    ? ` data-video="${escapeAttribute(videoAssetUrl)}"`
    : '';
  return `<img class="${classes}" src="${escapeAttribute(assetUrl)}"${videoAttribute} alt="${escapeAttribute(alt)}" style="${size}">`;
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

body {
  font-family: 'Inter', Arial, sans-serif;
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
  counter-increment: page;
  box-sizing: border-box;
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

.missing {
  background: var(--paper-deep);
  border: 2px dashed var(--line);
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

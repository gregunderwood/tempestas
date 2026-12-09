// What each card in a reel says, and the HTML page it is shot from.

import { escapeHtml } from './deck.mjs';
import { countWords, limitWords, splitSentences } from './markdown-text.mjs';
import { shortenCommit } from './storyboard.mjs';

const DETAIL_WORDS_AT_MOST = 40;
const HEADING_WORDS_AT_MOST = 24;
const FINDING_WORDS_AT_MOST = 22;
const INK = '#0f151e';
const PANEL = '#18212d';
const ACCENT = '#f2b33d';
const TEXT = '#f4f6f8';
const MUTED = '#a9b4c2';
const PASS = '#5fd38d';
const FAIL = '#ff7b72';
const FONT = `'Inter', 'Noto Sans', system-ui, sans-serif`;
const REVIEW_NOTE_EXPLANATION =
  'Its last findings were fixed, but no later round reviewed the fixes.';

// Measured in the reel's Chrome; the details stop a line above the footer, so one line wrapped more than estimated still clears it.
export const CARD_SPACE = {
  headingTop: 224,
  headingLinePixels: 83,
  headingGapPixels: 44,
  charactersPerHeadingLine: 36,
  detailLinePixels: 59,
  detailGapPixels: 22,
  charactersPerDetailLine: 64,
  detailsBottom: 950,
};

const CARD_DESCRIBERS = {
  statement: describeStatementCard,
  'api-examples': describeApiCard,
  'red-green': describeRedGreenCard,
  safety: describeSafetyCard,
  verified: describeVerifiedCard,
  review: describeReviewCard,
  next: describeNextCard,
};

export function isCardScene(scene) {
  return Object.hasOwn(CARD_DESCRIBERS, scene.layout);
}

export function describeTitleCard(storyboard) {
  return {
    layout: 'title',
    eyebrow: `Pull request #${storyboard.pullRequest}`,
    heading: storyboard.title,
    details: [],
    table: null,
    areDetailsOptional: false,
    footer: describeFooter(storyboard, []),
  };
}

export function describeEndCard(storyboard) {
  return {
    layout: 'end',
    eyebrow: `Pull request #${storyboard.pullRequest}`,
    heading: 'The whole story is on the PR',
    details: [storyboard.url],
    table: null,
    areDetailsOptional: false,
    footer: describeFooter(storyboard, []),
  };
}

export function describeSceneCard(storyboard, scene) {
  const card = {
    layout: scene.layout,
    eyebrow: scene.act,
    heading: scene.onScreen,
    details: [],
    table: null,
    areDetailsOptional: false,
    ...CARD_DESCRIBERS[scene.layout](scene),
  };
  return {
    ...card,
    details: fitDetailsOnCard(card.heading, card.details),
    footer: describeFooter(storyboard, scene.evidence),
  };
}

// A detail that would reach the footer is dropped, with the ones after it, and a last line says how many the PR still holds.
export function fitDetailsOnCard(heading, details) {
  const room = measureDetailsRoom(heading);
  const fitted = [];
  let usedPixels = 0;
  for (const [index, detail] of details.entries()) {
    const isLast = index === details.length - 1;
    const roomForThis = isLast ? room : room - measureDetailPixels('');
    const detailPixels = measureDetailPixels(detail);
    if (usedPixels + detailPixels > roomForThis) {
      return [...fitted, describeMoreOnPullRequest(details.length - index)];
    }
    fitted.push(detail);
    usedPixels += detailPixels;
  }
  return fitted;
}

function measureDetailsRoom(heading) {
  const headingLines = countLines(heading, CARD_SPACE.charactersPerHeadingLine);
  const detailsTop =
    CARD_SPACE.headingTop +
    headingLines * CARD_SPACE.headingLinePixels +
    CARD_SPACE.headingGapPixels;
  return CARD_SPACE.detailsBottom - detailsTop;
}

export function measureDetailPixels(detail) {
  const lines = countLines(detail, CARD_SPACE.charactersPerDetailLine);
  return lines * CARD_SPACE.detailLinePixels + CARD_SPACE.detailGapPixels;
}

function countLines(text, charactersPerLine) {
  return Math.max(1, Math.ceil(text.length / charactersPerLine));
}

function describeMoreOnPullRequest(count) {
  return `And ${count} more on the PR.`;
}

// The deck's 12-word headline cuts a sentence short; a card has room for the whole first sentence.
function describeStatementCard(scene) {
  const [firstSentence, ...rest] = splitSentences(scene.narration);
  const isHeadlineSentence =
    firstSentence && countWords(firstSentence) <= HEADING_WORDS_AT_MOST;
  return {
    heading: isHeadlineSentence ? firstSentence : scene.onScreen,
    details: takeWholeSentences(
      isHeadlineSentence ? rest : [firstSentence, ...rest],
      DETAIL_WORDS_AT_MOST,
    ),
    areDetailsOptional: true,
  };
}

function takeWholeSentences(sentences, wordLimit) {
  const taken = [];
  let wordCount = 0;
  for (const sentence of sentences.filter(Boolean)) {
    wordCount += countWords(sentence);
    if (wordCount > wordLimit) break;
    taken.push(sentence);
  }
  return taken;
}

function describeApiCard(scene) {
  const { content } = scene;
  return {
    table: {
      header: [
        'Request',
        'Call',
        `Before, ${shortenCommit(content.base)}`,
        `After, ${shortenCommit(content.head)}`,
      ],
      rows: content.requests.map((request) => ({
        cells: [
          request.name,
          `${request.method} ${request.path}`,
          describeStatus(request.before),
          describeAfterStatus(request),
        ],
        isGood: request.isAsExpected,
      })),
    },
  };
}

function describeAfterStatus(request) {
  const status = describeStatus(request.after);
  if (request.isAsExpected) return status;
  return `${status}, expected ${request.expectStatus}`;
}

function describeStatus(exchange) {
  return exchange.errorCode
    ? `${exchange.status} ${exchange.errorCode}`
    : String(exchange.status);
}

function describeRedGreenCard(scene) {
  const { content } = scene;
  return {
    table: {
      header: [
        'Spec',
        `At the base, ${shortenCommit(content.base)}`,
        `At head, ${shortenCommit(content.head)}`,
      ],
      rows: content.specs.map((spec) => ({
        cells: [spec.spec.split('/').at(-1), spec.base, spec.head],
        isGood: spec.verdict === 'proven',
      })),
    },
  };
}

// The plan names its proofs before the work, so only a proof the PR shows ran is called proven.
function describeSafetyCard(scene) {
  const { invariant, proofs } = scene.content;
  const shown = proofs.filter((proof) => proof.shownBy !== null);
  const failed = proofs.filter((proof) => Boolean(proof.failedBy));
  const planned = proofs.filter(
    (proof) => proof.shownBy === null && !proof.failedBy,
  );
  return {
    details: [
      invariant,
      ...(shown.length > 0
        ? [`Proven by ${shown.map((proof) => proof.proof).join('; ')}.`]
        : []),
      ...(failed.length > 0
        ? [`Failed: ${failed.map((proof) => proof.proof).join('; ')}.`]
        : []),
      ...(planned.length > 0
        ? [`To be proven by ${planned.map((proof) => proof.proof).join('; ')}.`]
        : []),
    ],
  };
}

function describeVerifiedCard(scene) {
  const { content } = scene;
  return {
    details: [
      ...(content.gate ? [content.gate] : []),
      ...(content.reviewNote
        ? [`${content.reviewNote}. ${REVIEW_NOTE_EXPLANATION}`]
        : []),
      ...content.checks.map(
        (check) => `${check.lead}${check.isBench ? ' (bench run)' : ''}.`,
      ),
    ],
  };
}

function describeReviewCard(scene) {
  return {
    details: scene.content.findings.map(
      (finding) =>
        `Round ${finding.round}, ${finding.rating}: ${limitWords(finding.problem, FINDING_WORDS_AT_MOST)}`,
    ),
  };
}

function describeNextCard(scene) {
  return {
    details: scene.content.steps.map((step) => splitSentences(step)[0] ?? step),
  };
}

function describeFooter(storyboard, evidence) {
  return {
    source: `#${storyboard.pullRequest} at ${shortenCommit(storyboard.head)}`,
    staleNote: describeStaleNote(storyboard, listStaleCommits(evidence)),
  };
}

export function listStaleCommits(evidence) {
  return [
    ...new Set(
      evidence
        .filter((reference) => reference.isStale && reference.commit)
        .map((reference) => shortenCommit(reference.commit)),
    ),
  ];
}

// Evidence from another commit may be older than head or from a later build, so the note says only that it differs.
export function describeStaleNote(storyboard, staleCommits) {
  if (staleCommits.length === 0) return null;
  return `Captured at ${staleCommits.join(', ')}, not at head ${shortenCommit(storyboard.head)}`;
}

export function countCardWords(card, isDetailed) {
  const shownDetails =
    isDetailed || !card.areDetailsOptional ? card.details : [];
  const tableCells = card.table
    ? [...card.table.header, ...card.table.rows.flatMap((row) => row.cells)]
    : [];
  return [card.heading, ...shownDetails, ...tableCells]
    .map(countWords)
    .reduce((sum, words) => sum + words, 0);
}

export function renderCardPage(card, isDetailed) {
  const shownDetails =
    isDetailed || !card.areDetailsOptional ? card.details : [];
  return renderPage(
    `<main class="card ${card.layout}">
  <p class="eyebrow">${escapeHtml(card.eyebrow)}</p>
  <h1>${escapeHtml(card.heading)}</h1>
  ${shownDetails.map((detail) => `<p class="detail">${escapeHtml(detail)}</p>`).join('\n  ')}
  ${card.table ? renderTable(card.table) : ''}
</main>
<footer>
  <span>${escapeHtml(card.footer.source)}</span>
  ${card.footer.staleNote ? `<span class="stale">${escapeHtml(card.footer.staleNote)}</span>` : ''}
</footer>`,
    INK,
  );
}

function renderTable(table) {
  const header = `<tr>${table.header.map((cell) => `<th>${escapeHtml(cell)}</th>`).join('')}</tr>`;
  const rows = table.rows.map(
    (row) =>
      `<tr class="${row.isGood ? 'good' : 'bad'}">${row.cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`,
  );
  return `<table>${header}${rows.join('')}</table>`;
}

// A transparent page laid over a screenshot or a clip: a label at the top and the stale note at the bottom.
export function renderOverlayPage({ label, staleNote }) {
  return renderPage(
    `${label ? `<p class="label">${escapeHtml(label)}</p>` : ''}
${staleNote ? `<p class="overlay-stale">${escapeHtml(staleNote)}</p>` : ''}`,
    'transparent',
  );
}

function renderPage(body, background) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: ${background}; }
  body { font-family: ${FONT}; color: ${TEXT}; }
  .card { box-sizing: border-box; height: 1080px; padding: 150px 160px 0; border-left: 14px solid ${ACCENT}; }
  .title, .end { display: flex; flex-direction: column; justify-content: center; padding-top: 0; }
  .eyebrow { margin: 0 0 28px; font-size: 34px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: ${ACCENT}; }
  h1 { margin: 0 0 44px; max-width: 1560px; font-size: 72px; line-height: 1.15; font-weight: 700; }
  .title h1 { font-size: 88px; }
  .detail { margin: 0 0 22px; max-width: 1500px; font-size: 42px; line-height: 1.4; color: ${MUTED}; }
  table { border-collapse: collapse; font-size: 32px; background: ${PANEL}; }
  th { padding: 16px 28px; text-align: left; color: ${MUTED}; font-weight: 600; border-bottom: 2px solid #2b3747; }
  td { padding: 16px 28px; border-bottom: 1px solid #2b3747; }
  tr.good td:last-child { color: ${PASS}; font-weight: 600; }
  tr.bad td:last-child { color: ${FAIL}; font-weight: 600; }
  footer { position: absolute; left: 174px; right: 160px; bottom: 36px; display: flex; justify-content: space-between; font-size: 26px; color: ${MUTED}; }
  .stale, .overlay-stale { color: ${ACCENT}; }
  .label { position: absolute; top: 40px; left: 48px; margin: 0; padding: 14px 28px; border-radius: 12px; background: rgba(15, 21, 30, 0.9); border-left: 6px solid ${ACCENT}; font-size: 36px; font-weight: 600; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3); }
  .overlay-stale { position: absolute; top: 40px; right: 48px; margin: 0; padding: 10px 20px; border-radius: 10px; background: rgba(15, 21, 30, 0.85); font-size: 26px; }
</style></head><body>
${body}
</body></html>
`;
}

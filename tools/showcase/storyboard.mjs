import { isAsExpected } from './api-examples.mjs';
import { VERDICTS, describeRun } from './red-green-proof.mjs';
import {
  capitalize,
  countWords,
  dropBoldLead,
  limitWords,
  makeHeadline,
  readBoldLead,
  readBullets,
  readSection,
  splitSentences,
  toPlainText,
} from './markdown-text.mjs';
import { OUTCOMES, listHardeningFindings } from './review-rounds.mjs';

export const STORYBOARD_VERSION = 1;
export const SHORT_COMMIT_LENGTH = 7;
export const ON_SCREEN_WORDS_AT_MOST = 12;
export const ACTS = {
  problem: 'Problem',
  change: 'Change',
  seeIt: 'See it',
  underTheHood: 'Under the hood',
  proof: 'Proof',
  hardened: 'Hardened in review',
  next: 'What’s next',
};

const WORDS_SPOKEN_PER_SECOND = 2.5;
const SHORTEST_SCENE_SECONDS = 8;
const REQUESTS_PER_SCENE = 6;
const CHECKS_PER_SCENE = 6;
const FINDINGS_PER_SCENE = 3;
const NEXT_STEPS_AT_MOST = 5;
const NEXT_STEP_WORDS_AT_MOST = 24;
const SPEAKER_NOTES_LENGTH_AT_MOST = 4000;
const SLIDE_ID_LENGTH_AT_MOST = 64;
const RESERVED_SLIDE_IDS = ['cover'];
const DISTINCTIVE_WORD_LENGTH = 4;
const BENCH_WORDS = ['bench', 'runs', 'real', 'hardware', 'with', 'from'];
const SOURCE_EXTENSION = /\.(ts|mjs|js|py)$/;
const CONVENTIONAL_PREFIX = /^\w+(\([^)]*\))?!?:\s*/;
const CLOSING_KEYWORD =
  /^\s*(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#\d+\.?\s*$/i;
const SCREENSHOT_KEY = /^(.+)-(desktop|phone)-(before|after)$/;
const GATE_CHECK = /\bgate\b|run-many/i;
const BENCH_RUN = /\bbench\b|real hardware/i;
const CHECK_START = /^[A-Z0-9`]/;
const SLIDE_ID_UNSAFE = /[^A-Za-z0-9_-]+/g;
const PLAN_EVIDENCE_ID = 'showcase-plan';

const RECAPTURE_COMMANDS = {
  screenshots: (context, item) =>
    `tools/pr-screenshots.sh ${describeScreenshotOptions(context, item)}${context.pullRequest.number} ${listRecapturePages(context, item).join(' ')}`,
  walkthrough: (context, item) =>
    `tools/showcase/walkthrough.sh ${context.pullRequest.number} ${item.id}`,
  'api-examples': (context) =>
    `tools/showcase/api-capture.sh ${context.pullRequest.number}`,
  'red-green': (context) =>
    `tools/showcase/red-green.sh ${context.pullRequest.number}`,
  reel: (context) => `tools/showcase/reel.sh ${context.pullRequest.number}`,
};

const EVIDENCE_SCENE_BUILDERS = {
  screenshots: buildScreenshotScenes,
  walkthrough: buildWalkthroughScenes,
  'api-examples': buildApiScenes,
  'red-green': buildRedGreenScenes,
};

const CAPTURED_KINDS = Object.keys(EVIDENCE_SCENE_BUILDERS);

// A capture tool names its items its own way, so a plan item is found by what it captures before its id.
const PLAN_ITEM_FINDERS = {
  walkthrough: (context, item) =>
    listPlanItemsOfKind(context, item.kind).filter((planItem) =>
      isSameWalkthroughScript(planItem, item),
    ),
  screenshots: (context, item) =>
    listPlanItemsOfKind(context, item.kind).filter((planItem) =>
      listFilePages(item).some((filePage) => isPlannedPage(planItem, filePage)),
    ),
};

export function buildStoryboard(inputs) {
  const context = createContext(inputs);
  const scenes = [
    ...buildStoryScenes(context),
    ...buildEvidenceScenes(context, ['screenshots', 'walkthrough']),
    ...buildEvidenceScenes(context, ['api-examples']),
    ...buildEvidenceScenes(context, ['red-green']),
    ...buildSafetyScenes(context),
    ...buildVerifiedScenes(context),
    ...buildReviewScenes(context),
    ...buildNextScenes(context),
  ]
    .map(addLength)
    .map(makeIdsUnique());
  const stale = listStaleEvidence(context);
  return {
    version: STORYBOARD_VERSION,
    pullRequest: inputs.pullRequest.number,
    title: describePullRequestTitle(inputs.pullRequest.title),
    url: inputs.pullRequest.url,
    head: inputs.pullRequest.headSha,
    issue: inputs.plan?.issue ?? null,
    audience: inputs.plan?.audience ?? 'developers and product owners',
    builtAt: inputs.builtAt,
    scenes,
    stale,
    recaptureCommands: [...new Set(stale.map((item) => item.command))],
    leftOut: listLeftOutEvidence(context),
  };
}

function createContext({
  pullRequest,
  plan,
  evidence,
  evidenceData,
  comments,
  gate,
}) {
  return {
    pullRequest,
    plan,
    evidence,
    evidenceData: evidenceData ?? {},
    comments: comments ?? [],
    gate: gate ?? null,
    headSha: pullRequest.headSha,
  };
}

export function describePullRequestTitle(title) {
  return capitalize(title.replace(CONVENTIONAL_PREFIX, ''));
}

export function isCapturedAt(item, headSha) {
  if (!item.commit || !headSha) return false;
  const [shorter, longer] = [item.commit, headSha].sort(
    (first, second) => first.length - second.length,
  );
  return shorter.length >= SHORT_COMMIT_LENGTH && longer.startsWith(shorter);
}

export function shortenCommit(commit) {
  return (commit ?? '').slice(0, SHORT_COMMIT_LENGTH);
}

export function describeExchangeStatus(exchange) {
  return exchange.errorCode
    ? `${exchange.status} ${exchange.errorCode}`
    : String(exchange.status);
}

function listStaleEvidence(context) {
  return context.evidence
    .filter((item) => !isCapturedAt(item, context.headSha))
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      commit: item.commit ?? null,
      command: describeRecapture(context, item),
    }));
}

function describeRecapture(context, item) {
  const command = RECAPTURE_COMMANDS[item.kind];
  if (!command) return `capture ${item.id} again by hand, at head`;
  return command(context, item);
}

function describeScreenshotOptions(context, item) {
  const planItems = listPlanItemsFor(context, item);
  const hasBefore = Object.keys(item.files ?? {}).some((key) =>
    key.endsWith('-before'),
  );
  const isPlannedAfterOnly =
    planItems.length > 0 &&
    planItems.every((planItem) => planItem.details.mode === 'after-only');
  const options = [];
  if (isPlannedAfterOnly || !hasBefore) options.push('--after-only');
  if (planItems.some((planItem) => planItem.details.history)) {
    options.push('--history');
  }
  return options.map((option) => `${option} `).join('');
}

function listRecapturePages(context, item) {
  const plannedPages = listPlanItemsFor(context, item).flatMap(
    (planItem) => planItem.details.pages,
  );
  const unplannedPages = listFilePages(item)
    .filter((filePage) => !findPagePlanItem(context, filePage))
    .map((filePage) => findPageArgument(context, item, filePage));
  return [...new Set([...plannedPages, ...unplannedPages])];
}

function listLeftOutEvidence(context) {
  return (context.plan?.evidence ?? []).flatMap((planItem) => {
    if (planItem.kind === 'safety') return [];
    if (!CAPTURED_KINDS.includes(planItem.kind)) {
      return [
        {
          id: planItem.id,
          kind: planItem.kind,
          reason: 'no capture tool records this kind yet',
        },
      ];
    }
    const isCaptured = context.evidence.some((item) =>
      listPlanItemsFor(context, item).includes(planItem),
    );
    if (isCaptured) return [];
    return [
      {
        id: planItem.id,
        kind: planItem.kind,
        reason:
          'planned, but nothing on the PR or in this checkout’s manifest captured it',
      },
    ];
  });
}

function listPlanItemsOfKind(context, kind) {
  return (context.plan?.evidence ?? []).filter(
    (planItem) => planItem.kind === kind,
  );
}

function listPlanItemsFor(context, item) {
  const matched = PLAN_ITEM_FINDERS[item.kind]?.(context, item) ?? [];
  if (matched.length > 0) return matched;
  return listPlanItemsOfKind(context, item.kind).filter(
    (planItem) => planItem.id === item.id,
  );
}

function findPlanItem(context, item) {
  return listPlanItemsFor(context, item)[0] ?? null;
}

function isSameWalkthroughScript(planItem, item) {
  return Boolean(item.script) && planItem.details.script === item.script;
}

function isPlannedPage(planItem, filePage) {
  return planItem.details.pages.some(
    (page) => toScreenshotFilePage(page) === filePage,
  );
}

function findPagePlanItem(context, filePage) {
  return (
    listPlanItemsOfKind(context, 'screenshots').find((planItem) =>
      isPlannedPage(planItem, filePage),
    ) ?? null
  );
}

function listFilePages(item) {
  return groupScreenshotsByPage(item.files).map((group) => group.page);
}

// A file name has lost the page's slashes, so the page comes from the comment's headings or the plan.
function findPageArgument(context, item, filePage) {
  const knownPages = [
    ...(item.pages ?? []),
    ...listPlanItemsOfKind(context, 'screenshots').flatMap(
      (planItem) => planItem.details.pages,
    ),
  ];
  return (
    knownPages.find((page) => toScreenshotFilePage(page) === filePage) ??
    filePage
  );
}

function describePagePath(pageArgument) {
  return `/${pageArgument.split('=').at(-1).replace(/^\//, '')}`;
}

function toScreenshotFilePage(pageArgument) {
  return describePagePath(pageArgument).slice(1).replaceAll('/', '-');
}

function createScene({
  id,
  act,
  layout,
  onScreen,
  narration,
  evidence,
  content,
}) {
  return {
    id: toSlideId(id),
    act,
    layout,
    onScreen: limitWords(onScreen, ON_SCREEN_WORDS_AT_MOST),
    narration: limitNarration(narration),
    evidence,
    content,
  };
}

function toSlideId(text) {
  return text
    .replace(SLIDE_ID_UNSAFE, '-')
    .replace(/^-|-$/g, '')
    .slice(0, SLIDE_ID_LENGTH_AT_MOST);
}

function makeIdsUnique() {
  const takenIds = new Set(RESERVED_SLIDE_IDS);
  return (scene) => {
    let id = scene.id;
    for (let copy = 2; takenIds.has(id); copy += 1) {
      const suffix = `-${copy}`;
      id = `${scene.id.slice(0, SLIDE_ID_LENGTH_AT_MOST - suffix.length)}${suffix}`;
    }
    takenIds.add(id);
    return { ...scene, id };
  };
}

function limitNarration(narration) {
  const plain = narration.replace(/\s+/g, ' ').trim();
  if (plain.length <= SPEAKER_NOTES_LENGTH_AT_MOST) return plain;
  return `${plain.slice(0, SPEAKER_NOTES_LENGTH_AT_MOST - 1)}…`;
}

function addLength(scene) {
  const spokenSeconds = Math.ceil(
    countWords(scene.narration) / WORDS_SPOKEN_PER_SECOND,
  );
  return {
    ...scene,
    seconds: Math.max(
      SHORTEST_SCENE_SECONDS,
      spokenSeconds,
      scene.content.playSeconds ?? 0,
    ),
  };
}

function referToEvidence(context, item) {
  return {
    id: item.id,
    kind: item.kind,
    commit: item.commit ?? null,
    isStale: !isCapturedAt(item, context.headSha),
  };
}

function referToPlan(context) {
  return {
    id: PLAN_EVIDENCE_ID,
    kind: 'plan',
    issue: context.plan.issue,
    commit: null,
    isStale: false,
  };
}

function referToPullRequest(context, section) {
  return {
    id: toSlideId(section.toLowerCase()),
    kind: 'pull-request',
    section,
    commit: context.headSha,
    isStale: false,
  };
}

function buildStoryScenes(context) {
  if (!context.plan) return buildProblemFromPullRequest(context);
  const { story } = context.plan;
  return [
    createScene({
      id: 'problem',
      act: ACTS.problem,
      layout: 'statement',
      onScreen: makeHeadline(story.before, ON_SCREEN_WORDS_AT_MOST),
      narration: story.before,
      evidence: [referToPlan(context)],
      content: { source: `The showcase plan on #${context.plan.issue}` },
    }),
    createScene({
      id: 'change',
      act: ACTS.change,
      layout: 'statement',
      onScreen: makeHeadline(story.change, ON_SCREEN_WORDS_AT_MOST),
      narration: `${story.change} ${story.why}`,
      evidence: [referToPlan(context)],
      content: { source: `The showcase plan on #${context.plan.issue}` },
    }),
  ];
}

function buildProblemFromPullRequest(context) {
  const whyParagraph = readWhyParagraph(context.pullRequest.body);
  if (!whyParagraph) return [];
  return [
    createScene({
      id: 'problem',
      act: ACTS.problem,
      layout: 'statement',
      onScreen: makeHeadline(
        splitSentences(whyParagraph)[0],
        ON_SCREEN_WORDS_AT_MOST,
      ),
      narration: whyParagraph,
      evidence: [referToPullRequest(context, 'Description')],
      content: {
        source: `The description of PR #${context.pullRequest.number}`,
      },
    }),
  ];
}

function readWhyParagraph(body) {
  const paragraphs = (body ?? '').split(/\n\s*\n/).map((text) => text.trim());
  const firstProse = paragraphs.find(
    (paragraph) =>
      paragraph !== '' &&
      !CLOSING_KEYWORD.test(paragraph) &&
      !paragraph.startsWith('#'),
  );
  return firstProse ? toPlainText(firstProse) : '';
}

function buildEvidenceScenes(context, kinds) {
  return kinds.flatMap((kind) =>
    context.evidence
      .filter((item) => item.kind === kind)
      .flatMap((item) => EVIDENCE_SCENE_BUILDERS[kind](context, item)),
  );
}

export function groupScreenshotsByPage(files) {
  const groups = new Map();
  for (const [key, url] of Object.entries(files ?? {})) {
    const parts = SCREENSHOT_KEY.exec(key);
    if (!parts) continue;
    const [, page, formFactor, side] = parts;
    if (!groups.has(page)) {
      groups.set(page, {
        page,
        desktop: { before: null, after: null },
        phone: { before: null, after: null },
      });
    }
    groups.get(page)[formFactor][side] = url;
  }
  return [...groups.values()];
}

function buildScreenshotScenes(context, item) {
  return groupScreenshotsByPage(item.files).map((group) => {
    const planItem = findPagePlanItem(context, group.page);
    const hasBefore = Boolean(group.desktop.before || group.phone.before);
    const pagePath = describePagePath(
      findPageArgument(context, item, group.page),
    );
    const proves =
      planItem?.proves ??
      `Screenshots of ${pagePath}, taken on this PR by tools/pr-screenshots.sh${context.plan ? ', though its showcase plan did not list them' : ''}.`;
    const sides = hasBefore
      ? 'Before is the merge-base and after is this PR'
      : 'Taken at this PR’s head';
    return createScene({
      id: `${item.id}-${group.page}`,
      act: ACTS.seeIt,
      layout: 'screenshots',
      onScreen: planItem
        ? makeHeadline(planItem.proves, ON_SCREEN_WORDS_AT_MOST)
        : `${pagePath}, ${hasBefore ? 'before and after' : 'as it is now'}`,
      narration: `${proves} ${sides}, at desktop and phone width, on a local stack with the fake hardware driver.`,
      evidence: [referToEvidence(context, item)],
      content: { ...group, page: pagePath, hasBefore },
    });
  });
}

function buildWalkthroughScenes(context, item) {
  const planItem = findPlanItem(context, item);
  const files = item.files ?? {};
  const chapters = context.evidenceData[files.chapters] ?? item.chapters ?? [];
  const stills = files.stills ?? [];
  const picture = files.poster ?? stills.at(-1) ?? files.gif ?? null;
  if (!files.mp4 && !picture) return [];
  const proves = planItem?.proves ?? item.summary ?? 'The walkthrough.';
  const chapterList = chapters
    .map((chapter, index) => `${index + 1}, ${chapter.title}`)
    .join('; ');
  const overview = createScene({
    id: item.id,
    act: ACTS.seeIt,
    layout: 'walkthrough',
    onScreen: makeHeadline(proves, ON_SCREEN_WORDS_AT_MOST),
    narration: `${proves}${chapterList ? ` It runs in ${chapters.length} chapters: ${chapterList}.` : ''} Real waits are sped up and labelled with their real length.`,
    evidence: [referToEvidence(context, item)],
    content: {
      video: files.mp4 ?? null,
      picture,
      player: files.player ?? null,
      chapters: chapters.map(({ title, seconds }) => ({ title, seconds })),
    },
  });
  const chapterScenes = chapters.flatMap((chapter, index) => {
    const still = stills[index];
    if (!still) return [];
    const nextStart = chapters[index + 1]?.seconds;
    return [
      createScene({
        id: `${item.id}-chapter-${index + 1}`,
        act: ACTS.seeIt,
        layout: 'chapter',
        onScreen: chapter.title,
        narration: chapter.description || chapter.title,
        evidence: [referToEvidence(context, item)],
        content: {
          number: index + 1,
          count: chapters.length,
          title: chapter.title,
          startsAt: chapter.seconds,
          still,
          player: files.player ?? null,
          playSeconds:
            nextStart === undefined
              ? 0
              : Math.round(nextStart - chapter.seconds),
        },
      }),
    ];
  });
  return [overview, ...chapterScenes];
}

function buildApiScenes(context, item) {
  const capture = context.evidenceData[item.files?.data];
  const captured = capture?.items?.find(
    (candidate) => candidate.id === item.id,
  );
  if (!captured) return [];
  const requests = captured.requests.map((request) => ({
    name: request.name,
    method: request.method,
    path: request.path,
    expectStatus: request.expectStatus,
    before: pickExchange(request.before),
    after: pickExchange(request.after),
    isAsExpected: isAsExpected(request),
  }));
  return splitIntoChunks(requests, REQUESTS_PER_SCENE).map(
    (requestsShown, part) =>
      createScene({
        id: `${item.id}${part === 0 ? '' : `-${part + 1}`}`,
        act: ACTS.underTheHood,
        layout: 'api-examples',
        onScreen: makeHeadline(captured.proves, ON_SCREEN_WORDS_AT_MOST),
        narration: `${captured.proves} ${requestsShown.map(narrateRequest).join(' ')} Every request and response is in api.json.`,
        evidence: [referToEvidence(context, item)],
        content: {
          base: capture.base,
          head: capture.head,
          dataUrl: item.files.data,
          requests: requestsShown,
        },
      }),
  );
}

function pickExchange(exchange) {
  return { status: exchange.status, errorCode: exchange.errorCode ?? null };
}

function narrateRequest(request) {
  const after = describeExchangeStatus(request.after);
  const before = describeExchangeStatus(request.before);
  const change =
    before === after ? `${after}, as before` : `${after}, was ${before}`;
  return `${request.name}: ${request.method} ${request.path} answers ${change}.`;
}

function buildRedGreenScenes(context, item) {
  const proof = context.evidenceData[item.files?.data];
  const proven = proof?.items?.find((candidate) => candidate.id === item.id);
  if (!proven) return [];
  const specs = proven.specs.map((spec) => ({
    spec: spec.spec,
    verdict: spec.verdict,
    base: describeRun(spec.base),
    head: describeRun(spec.head),
  }));
  return [
    createScene({
      id: item.id,
      act: ACTS.proof,
      layout: 'red-green',
      onScreen: makeHeadline(proven.proves, ON_SCREEN_WORDS_AT_MOST),
      narration: `${proven.proves} ${specs.map((spec) => `${spec.spec}: ${spec.base} at the base, ${spec.head} at head.`).join(' ')}`,
      evidence: [referToEvidence(context, item)],
      content: { base: proof.base, head: proof.head, specs },
    }),
  ];
}

function buildSafetyScenes(context) {
  return listPlanItemsOfKind(context, 'safety').map((planItem) => {
    const proofs = planItem.details.provenBy.map((proof) => ({
      proof,
      shownBy: findProofShown(context, proof),
    }));
    return createScene({
      id: planItem.id,
      act: ACTS.proof,
      layout: 'safety',
      onScreen: makeHeadline(planItem.proves, ON_SCREEN_WORDS_AT_MOST),
      narration: `${planItem.details.invariant} ${narrateProofs(proofs)}`,
      evidence: [
        {
          id: planItem.id,
          kind: 'safety',
          issue: context.plan.issue,
          commit: null,
          isStale: false,
        },
      ],
      content: {
        invariant: planItem.details.invariant,
        provenBy: planItem.details.provenBy,
        isProven: proofs.every((proof) => proof.shownBy !== null),
        proofs,
      },
    });
  });
}

// The plan is written before the work, so a proof counts only once the PR shows it ran.
function findProofShown(context, proof) {
  const redGreenRun = findRedGreenRunAtHead(context, proof);
  if (redGreenRun) return redGreenRun;
  if (isBenchProofShown(context, proof))
    return 'a bench run in Verified locally';
  return null;
}

function findRedGreenRunAtHead(context, proof) {
  const redGreenItems = context.evidence.filter(
    (item) => item.kind === 'red-green' && isCapturedAt(item, context.headSha),
  );
  for (const item of redGreenItems) {
    const proven = context.evidenceData[item.files?.data]?.items?.find(
      (candidate) => candidate.id === item.id,
    );
    const spec = proven?.specs.find(
      (candidate) =>
        isSameSpec(candidate.spec, proof) &&
        candidate.verdict !== VERDICTS.failsAtHead,
    );
    if (spec)
      return `green at head, ${shortenCommit(item.commit)}, in the red-green run`;
  }
  return null;
}

function isSameSpec(specPath, proof) {
  const specName = specPath.split('/').at(-1).replace(SOURCE_EXTENSION, '');
  return proof.includes(specName);
}

function isBenchProofShown(context, proof) {
  if (!BENCH_RUN.test(proof)) return false;
  const distinctiveWords = listDistinctiveWords(proof);
  return readCheckBullets(context)
    .filter((bullet) => BENCH_RUN.test(bullet))
    .some((bullet) =>
      distinctiveWords.every((word) => bullet.toLowerCase().includes(word)),
    );
}

function listDistinctiveWords(proof) {
  return proof
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter(
      (word) =>
        word.length >= DISTINCTIVE_WORD_LENGTH && !BENCH_WORDS.includes(word),
    );
}

function narrateProofs(proofs) {
  const shown = proofs.filter((proof) => proof.shownBy !== null);
  const planned = proofs.filter((proof) => proof.shownBy === null);
  return [
    shown.length > 0
      ? `Proven by ${shown.map((proof) => `${proof.proof} (${proof.shownBy})`).join('; ')}.`
      : '',
    planned.length > 0
      ? `To be proven by ${planned.map((proof) => proof.proof).join('; ')}: the plan names it, but the PR does not show it ran yet.`
      : '',
  ]
    .filter((sentence) => sentence !== '')
    .join(' ');
}

function readCheckBullets(context) {
  return readBullets(
    readSection(context.pullRequest.body, 'Verified locally'),
  ).filter(isCheckBullet);
}

// The gate is shown from GitHub's check at head, never from the body's prose, which may describe an older commit.
function buildVerifiedScenes(context) {
  const checks = readCheckBullets(context)
    .filter((bullet) => !isGateCheck(bullet))
    .map(describeCheck);
  const gate = context.gate ? describeGatePassed(context.gate) : null;
  if (checks.length === 0 && !gate) return [];
  const parts =
    checks.length === 0 ? [[]] : splitIntoChunks(checks, CHECKS_PER_SCENE);
  return parts.map((checksShown, part) =>
    createScene({
      id: `verified${part === 0 ? '' : `-${part + 1}`}`,
      act: ACTS.proof,
      layout: 'verified',
      onScreen: describeVerifiedHeadline(gate, checksShown),
      narration: [
        part === 0 && gate ? gate : '',
        ...checksShown.map((check) => `${check.lead}. ${check.detail}`.trim()),
      ]
        .filter((sentence) => sentence !== '')
        .join(' '),
      evidence: [
        ...(part === 0 && context.gate ? [referToGate(context)] : []),
        ...(checksShown.length > 0
          ? [referToPullRequest(context, 'Verified locally')]
          : []),
      ],
      content: {
        gate: part === 0 ? gate : null,
        gateUrl: part === 0 ? (context.gate?.url ?? null) : null,
        checks: checksShown,
      },
    }),
  );
}

function describeVerifiedHeadline(gate, checksShown) {
  if (!gate) return 'Checked for real';
  if (checksShown.length === 0) return 'The gate passes at head';
  return 'The gate passes at head, and it was checked for real';
}

function describeGatePassed(gate) {
  return `GitHub’s gate check passed at ${shortenCommit(gate.commit)}: lint, typecheck, tests, build, the migration round trip and server coverage.`;
}

function referToGate(context) {
  return {
    id: 'gate',
    kind: 'gate',
    commit: context.gate.commit,
    isStale: !isCapturedAt({ commit: context.gate.commit }, context.headSha),
  };
}

// A check is written as a sentence; a lower-case bullet details the check above it, such as a failing test's name.
function isCheckBullet(bullet) {
  return CHECK_START.test(readBoldLead(bullet) ?? bullet);
}

function isGateCheck(bullet) {
  return GATE_CHECK.test(readBoldLead(bullet) ?? bullet);
}

function describeCheck(bullet) {
  const lead = readBoldLead(bullet);
  const rest = dropBoldLead(bullet);
  return {
    lead: toPlainText(lead ?? readFirstSentence(bullet)).replace(/[.:]$/, ''),
    detail: lead ? readFirstSentence(rest.split('\n')[0]) : '',
    isBench: BENCH_RUN.test(bullet),
  };
}

function readFirstSentence(markdown) {
  return splitSentences(toPlainText(markdown))[0] ?? '';
}

function buildReviewScenes(context) {
  const findings = listHardeningFindings(context.comments);
  if (findings.length === 0) return [];
  const onScreen = describeFindingCount(findings);
  return splitIntoChunks(findings, FINDINGS_PER_SCENE).map(
    (findingsShown, part, parts) =>
      createScene({
        id: `review${part === 0 ? '' : `-${part + 1}`}`,
        act: ACTS.hardened,
        layout: 'review',
        onScreen,
        narration: findingsShown.map(narrateFinding).join(' '),
        evidence: [
          ...new Set(findingsShown.map((finding) => finding.round)),
        ].map((round) => ({
          id: `review-round-${round}`,
          kind: 'review',
          commit: null,
          isStale: false,
        })),
        content: {
          part: part + 1,
          partCount: parts.length,
          findings: findingsShown,
        },
      }),
  );
}

function describeFindingCount(findings) {
  const counts = ['blocking', 'important']
    .map((rating) => ({
      rating,
      count: findings.filter((finding) => finding.rating === rating).length,
    }))
    .filter(({ count }) => count > 0)
    .map(({ rating, count }) => `${count} ${rating}`);
  const isAllFixed = findings.every(
    (finding) => finding.outcome === OUTCOMES.fixed,
  );
  const noun = findings.length === 1 ? 'finding' : 'findings';
  return `${counts.join(' and ')} ${noun}, ${isAllFixed ? 'fixed' : 'answered'} in review`;
}

function narrateFinding(finding) {
  const where = finding.location ? ` in ${finding.location}` : '';
  const answer = {
    [OUTCOMES.fixed]: `Fixed: ${finding.fix}`,
    [OUTCOMES.partlyFixed]: `Partly fixed: ${finding.fix}`,
    [OUTCOMES.declined]: `Declined: ${finding.fix}`,
    [OUTCOMES.unanswered]: 'Its answer is not on the PR.',
  }[finding.outcome];
  return `Round ${finding.round}, ${finding.rating}${where}: ${finding.problem} ${answer}`;
}

function buildNextScenes(context) {
  const steps = readBullets(
    readSection(context.pullRequest.body, 'After merge'),
  )
    .slice(0, NEXT_STEPS_AT_MOST)
    .map((bullet) => toPlainText(bullet));
  if (steps.length === 0) return [];
  return [
    createScene({
      id: 'next',
      act: ACTS.next,
      layout: 'next',
      onScreen: 'After merge',
      narration: steps.join(' '),
      evidence: [referToPullRequest(context, 'After merge')],
      content: {
        steps: steps.map(shortenStep),
      },
    }),
  ];
}

function shortenStep(step) {
  const sentences = splitSentences(step);
  let shortened = '';
  for (const sentence of sentences) {
    const longer = `${shortened} ${sentence}`.trim();
    if (countWords(longer) > NEXT_STEP_WORDS_AT_MOST) break;
    shortened = longer;
  }
  return shortened || limitWords(sentences[0] ?? step, NEXT_STEP_WORDS_AT_MOST);
}

function splitIntoChunks(list, size) {
  const chunks = [];
  for (let start = 0; start < list.length; start += size) {
    chunks.push(list.slice(start, start + size));
  }
  return chunks;
}

export function findWordyScenes(storyboard) {
  return storyboard.scenes.filter(
    (scene) => countWords(scene.onScreen) > ON_SCREEN_WORDS_AT_MOST,
  );
}

import { isAsExpected } from './api-examples.mjs';
import { findClosedIssue } from './capture-plan.mjs';
import { VERDICTS, describeRun } from './red-green-proof.mjs';
import { listMaskedCredentials } from './terminal-session.mjs';
import {
  OUTCOMES as SCENARIO_OUTCOMES,
  SCENARIO_COMPARISON_KIND,
  hasPassedAtHead,
} from './scenario-comparison.mjs';
import {
  capitalize,
  countWords,
  dropBoldLead,
  limitToSentences,
  limitWords,
  makeHeadline,
  readBoldLead,
  readBullets,
  readSection,
  splitSentences,
  toPlainText,
} from './markdown-text.mjs';
import {
  ANSWER_LABELS,
  OUTCOMES,
  UNANSWERED_TEXT,
  describeReviewState,
  listHardeningFindings,
} from './review-rounds.mjs';

export const STORYBOARD_VERSION = 1;
export const SHORT_COMMIT_LENGTH = 7;
export const ON_SCREEN_WORDS_AT_MOST = 12;
export const ISSUE_RELATIONS = {
  closes: 'closes',
  partOf: 'part of',
};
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
const BENCH_LEAD = /^(?:\*\*)?Bench run on ([A-Za-z0-9_-]+)(?::\*\*|\*\*:|:)/;
const SCENARIO_LEAD =
  /^(?:\*\*)?Scenario run:(?:\*\*)?\s+`?([a-z0-9][a-z0-9-]*)`?/;
const SCENARIO_COMMAND =
  /\btools\/(?:sandbox\/scenario|showcase\/scenarios)\.sh\s+`?([a-z0-9][a-z0-9-]*)/g;
const CAPPED_REVIEW_NOTE = 'Review stopped at the round-3 cap';
const CONVENTIONAL_PREFIX = /^\w+(\([^)]*\))?!?:\s*/;
const CLOSING_KEYWORD =
  /^\s*(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#\d+\.?\s*$/i;
const SCREENSHOT_KEY = /^(.+)-(desktop|phone)-(before|after)$/;
const GATE_CHECK = /\bgate\b|run-many/i;
const CHECK_START = /^[A-Z0-9`]/;
const SLIDE_ID_UNSAFE = /[^A-Za-z0-9_-]+/g;
const PLAN_EVIDENCE_ID = 'showcase-plan';
const INSTALLED_PACKAGES = 'package-lock.json';
const SHARED_LIBRARIES = 'libs/';
const CAPTURE_LIBRARIES = 'tools/lib/';
const SERVER_SOURCES = [
  'apps/server/src/',
  'apps/server/webpack.config.js',
  SHARED_LIBRARIES,
];
const SCENARIO_SOURCES = [
  ...SERVER_SOURCES,
  'apps/sim/',
  'apps/agent-linux/',
  'apps/agent-micropython/',
  'apps/broker/',
  'tools/sandbox/',
  'tools/showcase/scenarios.sh',
  'tools/showcase/scenarios.mjs',
  'tools/showcase/scenario-comparison.mjs',
  INSTALLED_PACKAGES,
];
const WEB_SOURCES = [
  'apps/web/src/',
  'apps/web/public/',
  'apps/web/project.json',
  'apps/web/proxy.conf.json',
];
const APP_SOURCES = [...WEB_SOURCES, ...SERVER_SOURCES];
const ALL_PROJECTS = ['apps/', SHARED_LIBRARIES, INSTALLED_PACKAGES];
const SCREENSHOT_SETUP = [
  'tools/pr-screenshots.sh',
  'tools/seed-reading-history.mjs',
  'tools/seed-runtime-history.mjs',
  CAPTURE_LIBRARIES,
];
const WALKTHROUGH_SETUP = [
  'apps/web-e2e/src/support/',
  'apps/web-e2e/src/stack/',
  'apps/web-e2e/playwright.walkthrough.config.ts',
  'tools/showcase/walkthrough.sh',
  'tools/showcase/walkthrough-media.mjs',
  'tools/showcase/pacing.mjs',
  'tools/showcase/caption-placement.mjs',
  'tools/showcase/cursor-placement.mjs',
  'tools/showcase/walkthrough-timeline.mjs',
  'tools/showcase/video-encoding.mjs',
  'tools/showcase/frame-timeline.mjs',
  'tools/e2e-stack.sh',
  CAPTURE_LIBRARIES,
];
const API_EXAMPLE_SETUP = [
  'tools/showcase/api-capture.sh',
  'tools/showcase/api-capture.mjs',
  'tools/showcase/api-examples.mjs',
  CAPTURE_LIBRARIES,
];
// A terminal session can run anything in the checkout, so any change but docs and tests can alter what it prints.
const WHOLE_CHECKOUT = '';
const TRANSCRIPT_LINES_ON_SLIDE = 14;
const NEVER_SHOWN_FILE = /\.md$/i;
const TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;
const PROJECT_ROOT = /^((?:apps|libs)\/[^/]+\/)/;
const CHANGED_FILES_NAMED_AT_MOST = 3;

const RECAPTURE_COMMANDS = {
  screenshots: (context, item) =>
    `tools/pr-screenshots.sh ${describeScreenshotOptions(context, item)}${context.pullRequest.number} ${listRecapturePages(context, item).join(' ')}`,
  walkthrough: (context, item) =>
    `tools/showcase/walkthrough.sh ${context.pullRequest.number} ${item.id}`,
  'api-examples': (context) =>
    `tools/showcase/api-capture.sh ${context.pullRequest.number}`,
  'red-green': (context) =>
    `tools/showcase/red-green.sh ${context.pullRequest.number}`,
  terminal: (context, item) =>
    `tools/showcase/terminal.sh ${describePlanOption(context)}${context.pullRequest.number} ${item.id} -- ${readTerminalCommand(context, item) ?? '<command>'}`,
  [SCENARIO_COMPARISON_KIND]: (context) =>
    `tools/showcase/scenarios.sh ${describePlanOption(context)}${context.pullRequest.number}`,
  reel: (context) => `tools/showcase/reel.sh ${context.pullRequest.number}`,
};

// A path ending in a slash, or the whole checkout, covers everything under it but tests, which change nothing on screen; any other path is one file.
const EVIDENCE_DEPENDENCIES = {
  screenshots: () => [...APP_SOURCES, INSTALLED_PACKAGES, ...SCREENSHOT_SETUP],
  walkthrough: (context, item) => [
    ...APP_SOURCES,
    INSTALLED_PACKAGES,
    ...WALKTHROUGH_SETUP,
    ...listWalkthroughScripts(context, item),
  ],
  'api-examples': () => [
    ...SERVER_SOURCES,
    INSTALLED_PACKAGES,
    ...API_EXAMPLE_SETUP,
  ],
  'red-green': (context, item) => listRedGreenDependencies(context, item),
  terminal: () => [WHOLE_CHECKOUT],
  [SCENARIO_COMPARISON_KIND]: () => SCENARIO_SOURCES,
};

const EVIDENCE_SCENE_BUILDERS = {
  screenshots: buildScreenshotScenes,
  walkthrough: buildWalkthroughScenes,
  'api-examples': buildApiScenes,
  'red-green': buildRedGreenScenes,
  terminal: buildTerminalScenes,
};

const CAPTURED_KINDS = Object.keys(EVIDENCE_SCENE_BUILDERS);

// A capture tool names its items its own way, so a plan item is found by its id, else by what it captures.
const PLAN_ITEM_FINDERS = {
  walkthrough: listWalkthroughPlanItems,
  screenshots: listScreenshotPlanItems,
};

export function buildStoryboard(inputs) {
  const context = createContext(inputs);
  const scenes = [
    ...buildStoryScenes(context),
    ...buildEvidenceScenes(context, ['screenshots', 'walkthrough', 'terminal']),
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
    issueRelation: describeIssueRelation(inputs),
    audience: inputs.plan?.audience ?? 'developers and product owners',
    builtAt: inputs.builtAt,
    scenes,
    stale,
    recaptureCommands: [...new Set(stale.map((item) => item.command))],
    leftOut: listLeftOutEvidence(context),
  };
}

function describeIssueRelation({ pullRequest, plan }) {
  if (!plan) return null;
  return findClosedIssue(pullRequest.body) === plan.issue
    ? ISSUE_RELATIONS.closes
    : ISSUE_RELATIONS.partOf;
}

function createContext({
  pullRequest,
  plan,
  evidence,
  evidenceData,
  changedFilesSinceCapture,
  comments,
  gate,
  planFile,
}) {
  return {
    pullRequest,
    plan,
    planFile: planFile ?? null,
    evidence,
    evidenceData: evidenceData ?? {},
    changedFilesSinceCapture: changedFilesSinceCapture ?? {},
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

// changedFilesSinceCapture maps each capture commit to `git diff --name-only <capture> <head>`, or to null when the commit cannot be found.
export function findStaleReason(context, item) {
  if (isCapturedAt(item, context.headSha)) return null;
  if (!item.commit) return 'no capture commit is recorded';
  const capturedAt = shortenCommit(item.commit);
  const listDependencies = EVIDENCE_DEPENDENCIES[item.kind];
  if (!listDependencies) return `captured at ${capturedAt}, not at head`;
  const changedFiles = context.changedFilesSinceCapture[item.commit];
  if (changedFiles === undefined)
    return `the changes since ${capturedAt} are unknown`;
  if (changedFiles === null)
    return `capture commit ${capturedAt} cannot be found`;
  const dependencies = listDependencies(context, item);
  const changedDependencies = changedFiles.filter(
    (file) => !NEVER_SHOWN_FILE.test(file) && isCoveredBy(dependencies, file),
  );
  if (changedDependencies.length === 0) return null;
  return `changed since ${capturedAt}: ${summarizeFiles(changedDependencies)}`;
}

export function isStale(context, item) {
  return findStaleReason(context, item) !== null;
}

function isCoveredBy(dependencies, file) {
  return dependencies.some((dependency) =>
    isFolderDependency(dependency)
      ? file.startsWith(dependency) && !TEST_FILE.test(file)
      : file === dependency,
  );
}

function isFolderDependency(dependency) {
  return dependency === WHOLE_CHECKOUT || dependency.endsWith('/');
}

function summarizeFiles(files) {
  const named = files.slice(0, CHANGED_FILES_NAMED_AT_MOST).join(', ');
  const unnamedCount = files.length - CHANGED_FILES_NAMED_AT_MOST;
  return unnamedCount > 0 ? `${named} and ${unnamedCount} more` : named;
}

function listWalkthroughScripts(context, item) {
  const plannedScripts = listPlanItemsFor(context, item).map(
    (planItem) => planItem.details.script,
  );
  return [item.script, ...plannedScripts].filter(Boolean);
}

// A spec is judged with its whole project and the shared libraries, since a change to a helper or config there can turn it red.
function listRedGreenDependencies(context, item) {
  const specs = listRedGreenSpecs(context, item);
  if (specs.length === 0) return ALL_PROJECTS;
  return [
    ...specs.flatMap((spec) => [spec, spec.match(PROJECT_ROOT)?.[1] ?? spec]),
    SHARED_LIBRARIES,
    INSTALLED_PACKAGES,
  ];
}

function listRedGreenSpecs(context, item) {
  const proven = findProvenItem(context, item);
  if (proven) return proven.specs.map((spec) => spec.spec);
  return listPlanItemsFor(context, item).flatMap(
    (planItem) => planItem.details.specs ?? [],
  );
}

function findProvenItem(context, item) {
  return (
    context.evidenceData[item.files?.data]?.items?.find(
      (candidate) => candidate.id === item.id,
    ) ?? null
  );
}

function listStaleEvidence(context) {
  return context.evidence.flatMap((item) => {
    const reason = findStaleReason(context, item);
    if (reason === null) return [];
    return [
      {
        id: item.id,
        kind: item.kind,
        commit: item.commit ?? null,
        reason,
        command: describeRecapture(context, item),
      },
    ];
  });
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
  const findPlanItems = PLAN_ITEM_FINDERS[item.kind] ?? listSameIdPlanItems;
  return findPlanItems(context, item);
}

function listSameIdPlanItems(context, item) {
  const sameIdPlanItem = findSameIdPlanItem(context, item);
  return sameIdPlanItem ? [sameIdPlanItem] : [];
}

function listWalkthroughPlanItems(context, item) {
  const sameIdPlanItems = listSameIdPlanItems(context, item);
  if (sameIdPlanItems.length > 0) return sameIdPlanItems;
  return listPlanItemsOfKind(context, item.kind).filter((planItem) =>
    isSameWalkthroughScript(planItem, item),
  );
}

function listScreenshotPlanItems(context, item) {
  const sameIdPlanItem = findSameIdPlanItem(context, item);
  const pagesLeftToMatch = listFilePages(item).filter(
    (filePage) => !isPlannedPage(sameIdPlanItem, filePage),
  );
  const pagePlanItems = listPlanItemsOfKind(context, item.kind).filter(
    (planItem) =>
      pagesLeftToMatch.some((filePage) => isPlannedPage(planItem, filePage)),
  );
  return [sameIdPlanItem, ...pagePlanItems].filter(Boolean);
}

function findScreenshotPlanItem(context, item, filePage) {
  const sameIdPlanItem = findSameIdPlanItem(context, item);
  if (isPlannedPage(sameIdPlanItem, filePage)) return sameIdPlanItem;
  return findPagePlanItem(context, filePage);
}

function findSameIdPlanItem(context, item) {
  return (
    listPlanItemsOfKind(context, item.kind).find(
      (planItem) => planItem.id === item.id,
    ) ?? null
  );
}

function findPlanItem(context, item) {
  return listPlanItemsFor(context, item)[0] ?? null;
}

function isSameWalkthroughScript(planItem, item) {
  return Boolean(item.script) && planItem.details.script === item.script;
}

function isPlannedPage(planItem, filePage) {
  return Boolean(
    planItem?.details.pages.some(
      (page) => toScreenshotFilePage(page) === filePage,
    ),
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

export function limitNarration(narration) {
  const plain = narration.replace(/\s+/g, ' ').trim();
  if (plain.length <= SPEAKER_NOTES_LENGTH_AT_MOST) return plain;
  return `${plain.slice(0, SPEAKER_NOTES_LENGTH_AT_MOST - 1)}…`;
}

export function addLength(scene) {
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
    isStale: isStale(context, item),
    isCapturedAtHead: isCapturedAt(item, context.headSha),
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
    const planItem = findScreenshotPlanItem(context, item, group.page);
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
    const still = findStillAtChapterEnd(stills, index);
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

// Each still is taken just after a chapter's card, before its step runs, and the last one at the very end.
function findStillAtChapterEnd(stills, chapterIndex) {
  return stills[chapterIndex + 1];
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

function buildTerminalScenes(context, item) {
  const files = item.files ?? {};
  const picture = files.poster ?? files.gif ?? null;
  if (!files.mp4 && !picture) return [];
  const session = context.evidenceData[files.data] ?? null;
  const proves =
    findPlanItem(context, item)?.proves ??
    item.summary ??
    'The terminal session.';
  return [
    createScene({
      id: item.id,
      act: ACTS.seeIt,
      layout: 'terminal',
      onScreen: makeHeadline(proves, ON_SCREEN_WORDS_AT_MOST),
      narration: `${proves} ${narrateSession(session)}`.trim(),
      evidence: [referToEvidence(context, item)],
      content: {
        command: readTerminalCommand(context, item),
        video: files.mp4 ?? null,
        picture,
        player: files.player ?? null,
        exitCode: session?.exitCode ?? null,
        seconds: session?.seconds ?? null,
        maskedCredentials: session ? listMaskedCredentials(session) : [],
        transcript: readTranscriptEnd(session?.transcript),
        transcriptUrl: files.data ?? null,
      },
    }),
  ];
}

// A Part of #N PR closes no issue, so its plan is found only through the file present.sh was given.
function describePlanOption(context) {
  return context.planFile ? `--plan ${context.planFile} ` : '';
}

function readTerminalCommand(context, item) {
  return (
    context.evidenceData[item.files?.data]?.commandLine ?? item.command ?? null
  );
}

function narrateSession(session) {
  if (!session) return '';
  const exit =
    session.exitCode === null ? '' : `, and exits ${session.exitCode}`;
  return [
    `The command runs for ${describeWholeSeconds(session.seconds)} as recorded${exit}.`,
    narrateMaskedVariables(session.maskedVariables ?? []),
    narrateMaskedPatterns(session.maskedPatterns ?? []),
  ]
    .filter(Boolean)
    .join(' ');
}

function narrateMaskedVariables(variableNames) {
  if (variableNames.length === 0) return '';
  return `The value of ${variableNames.join(', ')} is masked wherever it was printed.`;
}

function narrateMaskedPatterns(patternDescriptions) {
  if (patternDescriptions.length === 0) return '';
  return `${capitalize(patternDescriptions.join(' and '))} ${patternDescriptions.length === 1 ? 'is' : 'are'} masked wherever it was printed.`;
}

function describeWholeSeconds(seconds) {
  const wholeSeconds = Math.max(1, Math.round(seconds));
  return `${wholeSeconds} ${wholeSeconds === 1 ? 'second' : 'seconds'}`;
}

function readTranscriptEnd(transcript) {
  if (!transcript) return '';
  return transcript.split('\n').slice(-TRANSCRIPT_LINES_ON_SLIDE).join('\n');
}

function buildSafetyScenes(context) {
  return listPlanItemsOfKind(context, 'safety').map((planItem) => {
    const proofs = planItem.details.provenBy.map((proof) => ({
      proof,
      ...findProofStatus(context, proof),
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
        isFailed: proofs.some(isFailedProof),
        proofs,
      },
    });
  });
}

// The plan is written before the work, so a proof counts only once the PR shows it ran, never from prose.
function findProofStatus(context, proof) {
  const scenarioRun = findScenarioRunStatus(context, proof);
  if (scenarioRun) return scenarioRun;
  return { shownBy: findProofShown(context, proof), failedBy: null };
}

function findProofShown(context, proof) {
  const redGreenRun = findCurrentRedGreenRun(context, proof);
  if (redGreenRun) return redGreenRun;
  const benchHost = findBenchHostNamed(context, proof);
  if (benchHost) return `the bench run on ${benchHost} in Verified locally`;
  return null;
}

function isFailedProof(proof) {
  return Boolean(proof.failedBy);
}

function findScenarioRunStatus(context, proof) {
  const statuses = readScenariosNamed(proof).map((scenario) =>
    findOneScenarioStatus(context, scenario),
  );
  if (statuses.length === 0) return null;
  const failedStatus = statuses.find((status) => status?.failedBy);
  if (failedStatus) return failedStatus;
  if (statuses.includes(null)) return null;
  return {
    shownBy: statuses.map((status) => status.shownBy).join(', and '),
    failedBy: null,
  };
}

// A captured comparison outranks a hand-run bullet, and one that failed at head outranks one that passed.
function findOneScenarioStatus(context, scenario) {
  const comparedRuns = listCurrentComparedRuns(context, scenario);
  const failedRun = comparedRuns.find(
    ({ compared }) => !hasPassedAtHead(compared),
  );
  if (failedRun)
    return {
      shownBy: null,
      failedBy: describeFailedScenario(context, failedRun),
    };
  if (comparedRuns.length > 0)
    return {
      shownBy: describePassedScenario(context, comparedRuns[0]),
      failedBy: null,
    };
  if (listScenarioRunLeads(context).includes(scenario))
    return {
      shownBy: `the scenario run of ${scenario} in Verified locally`,
      failedBy: null,
    };
  return null;
}

function readScenariosNamed(proof) {
  const scenarios = [
    ...proof.replaceAll('`', '').matchAll(SCENARIO_COMMAND),
  ].map((match) => match[1]);
  return [...new Set(scenarios)];
}

function listCurrentComparedRuns(context, scenario) {
  return context.evidence
    .filter(
      (item) =>
        item.kind === SCENARIO_COMPARISON_KIND && !isStale(context, item),
    )
    .flatMap((item) => {
      const comparison = context.evidenceData[item.files?.data];
      return (comparison?.items ?? [])
        .filter((comparedItem) => comparedItem.id === item.id)
        .flatMap((comparedItem) => comparedItem.scenarios)
        .filter((compared) => compared.scenario === scenario)
        .map((compared) => ({ item, compared }));
    });
}

function describePassedScenario(context, { item }) {
  const capturedAt = shortenCommit(item.commit);
  if (isCapturedAt(item, context.headSha))
    return `passing at head, ${capturedAt}, in the scenario comparison`;
  return `passing at ${capturedAt} in the scenario comparison, and nothing it plays has changed since`;
}

function describeFailedScenario(context, { item, compared }) {
  const capturedAt = shortenCommit(item.commit);
  const commit = isCapturedAt(item, context.headSha)
    ? `head, ${capturedAt},`
    : capturedAt;
  return compared.outcome === SCENARIO_OUTCOMES.unplayedAtHead
    ? `${compared.scenario} did not play at ${commit} in the scenario comparison`
    : `${compared.scenario} fails at ${commit} in the scenario comparison`;
}

function listScenarioRunLeads(context) {
  return readBullets(readSection(context.pullRequest.body, 'Verified locally'))
    .map((bullet) => SCENARIO_LEAD.exec(bullet)?.[1])
    .filter(Boolean);
}

function findCurrentRedGreenRun(context, proof) {
  const redGreenItems = context.evidence.filter(
    (item) => item.kind === 'red-green' && !isStale(context, item),
  );
  for (const item of redGreenItems) {
    const spec = findProvenItem(context, item)?.specs.find(
      (candidate) =>
        isSameSpec(candidate.spec, proof) &&
        candidate.verdict !== VERDICTS.failsAtHead,
    );
    if (spec) return describeGreenRun(context, item);
  }
  return null;
}

function describeGreenRun(context, item) {
  const capturedAt = shortenCommit(item.commit);
  if (isCapturedAt(item, context.headSha))
    return `green at head, ${capturedAt}, in the red-green run`;
  return `green at ${capturedAt} in the red-green run, and nothing it runs has changed since`;
}

function isSameSpec(specPath, proof) {
  return proof.replaceAll('`', '').trim() === specPath;
}

function findBenchHostNamed(context, proof) {
  return (
    listBenchHosts(context).find((host) =>
      new RegExp(`\\b${host}\\b`, 'i').test(proof),
    ) ?? null
  );
}

function listBenchHosts(context) {
  return readBullets(readSection(context.pullRequest.body, 'Verified locally'))
    .map((bullet) => BENCH_LEAD.exec(bullet)?.[1])
    .filter(Boolean);
}

function narrateProofs(proofs) {
  const shown = proofs.filter((proof) => proof.shownBy !== null);
  const failed = proofs.filter(isFailedProof);
  const planned = proofs.filter(
    (proof) => proof.shownBy === null && !isFailedProof(proof),
  );
  return [
    shown.length > 0
      ? `Proven by ${shown.map((proof) => `${proof.proof} (${proof.shownBy})`).join('; ')}.`
      : '',
    failed.length > 0
      ? `Failed: ${failed.map((proof) => `${proof.proof} (${proof.failedBy})`).join('; ')}.`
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
  const reviewNote = describeReviewState(context.comments).isCapped
    ? CAPPED_REVIEW_NOTE
    : null;
  if (checks.length === 0 && !gate && !reviewNote) return [];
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
        part === 0 && reviewNote
          ? `${reviewNote}: its last blocking and important findings were fixed, but no further round reviewed those fixes.`
          : '',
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
        reviewNote: part === 0 ? reviewNote : null,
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
  return `GitHub’s gate check passed at ${shortenCommit(gate.commit)}.`;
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
    isBench: BENCH_LEAD.test(bullet),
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
  return `Round ${finding.round}, ${finding.rating}${where}: ${finding.problem} ${narrateAnswer(finding)}`;
}

function narrateAnswer(finding) {
  const label = ANSWER_LABELS[finding.outcome];
  if (!label) return UNANSWERED_TEXT;
  return `${label}: ${finding.fix}`;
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
        steps: steps.map((step) =>
          limitToSentences(step, NEXT_STEP_WORDS_AT_MOST),
        ),
      },
    }),
  ];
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

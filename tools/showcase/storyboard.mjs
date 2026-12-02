import { isAsExpected } from './api-examples.mjs';
import { describeRun } from './red-green-proof.mjs';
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

const SHORTEST_COMMIT = 7;
const WORDS_SPOKEN_PER_SECOND = 2.5;
const SHORTEST_SCENE_SECONDS = 8;
const REQUESTS_PER_SCENE = 6;
const CHECKS_PER_SCENE = 6;
const FINDINGS_PER_SCENE = 3;
const NEXT_STEPS_AT_MOST = 5;
const NEXT_STEP_WORDS_AT_MOST = 24;
const SPEAKER_NOTES_LENGTH_AT_MOST = 4000;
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
  screenshots: (pullRequest, item, planItem) =>
    `tools/pr-screenshots.sh ${describeScreenshotOptions(item, planItem)}${pullRequest} ${listScreenshotPages(item, planItem).join(' ')}`,
  walkthrough: (pullRequest, item) =>
    `tools/showcase/walkthrough.sh ${pullRequest} ${item.id}`,
  'api-examples': (pullRequest) =>
    `tools/showcase/api-capture.sh ${pullRequest}`,
  'red-green': (pullRequest) => `tools/showcase/red-green.sh ${pullRequest}`,
  reel: (pullRequest) => `tools/showcase/reel.sh ${pullRequest}`,
};

const EVIDENCE_SCENE_BUILDERS = {
  screenshots: buildScreenshotScenes,
  walkthrough: buildWalkthroughScenes,
  'api-examples': buildApiScenes,
  'red-green': buildRedGreenScenes,
};

const CAPTURED_KINDS = Object.keys(EVIDENCE_SCENE_BUILDERS);

// A capture tool names its items its own way, so a plan item is found by what it captures before its id.
const PLAN_ITEM_MATCHERS = {
  walkthrough: isSameWalkthroughScript,
  screenshots: isSameScreenshotPage,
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
  ].map(withLength);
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
}) {
  return {
    pullRequest,
    plan,
    evidence,
    evidenceData: evidenceData ?? {},
    comments: comments ?? [],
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
  return shorter.length >= SHORTEST_COMMIT && longer.startsWith(shorter);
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
  return command(context.pullRequest.number, item, findPlanItem(context, item));
}

function describeScreenshotOptions(item, planItem) {
  const options = [];
  const hasBefore = Object.keys(item.files ?? {}).some((key) =>
    key.endsWith('-before'),
  );
  if (planItem?.details.mode === 'after-only' || !hasBefore) {
    options.push('--after-only');
  }
  if (planItem?.details.history) options.push('--history');
  return options.map((option) => `${option} `).join('');
}

function listScreenshotPages(item, planItem) {
  if (planItem) return planItem.details.pages;
  return groupScreenshotsByPage(item.files).map((group) => group.page);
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
    const isCaptured = context.evidence.some(
      (item) => findPlanItem(context, item) === planItem,
    );
    if (isCaptured) return [];
    return [
      {
        id: planItem.id,
        kind: planItem.kind,
        reason: 'planned, but not on the PR or in the manifest',
      },
    ];
  });
}

function findPlanItem(context, item) {
  const sameKind = (context.plan?.evidence ?? []).filter(
    (planItem) => planItem.kind === item.kind,
  );
  const isPlannedAs = PLAN_ITEM_MATCHERS[item.kind];
  const matched = isPlannedAs
    ? sameKind.find((planItem) => isPlannedAs(planItem, item))
    : undefined;
  return (
    matched ?? sameKind.find((planItem) => planItem.id === item.id) ?? null
  );
}

function isSameWalkthroughScript(planItem, item) {
  return Boolean(item.script) && planItem.details.script === item.script;
}

function isSameScreenshotPage(planItem, item) {
  const pages = groupScreenshotsByPage(item.files).map((group) => group.page);
  return planItem.details.pages.some((page) =>
    pages.includes(toScreenshotFilePage(page)),
  );
}

// A file name has lost the page's slashes, so the plan's page argument names it when there is one.
function describePagePath(filePage, planItem) {
  const pageArgument = planItem?.details.pages.find(
    (page) => toScreenshotFilePage(page) === filePage,
  );
  return `/${pageArgument ? pageArgument.split('=').at(-1).replace(/^\//, '') : filePage}`;
}

function toScreenshotFilePage(pageArgument) {
  const afterPath = pageArgument.split('=').at(-1).replace(/^\//, '');
  return afterPath.replaceAll('/', '-');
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
  return text.replace(SLIDE_ID_UNSAFE, '-').replace(/^-|-$/g, '');
}

function limitNarration(narration) {
  const plain = narration.replace(/\s+/g, ' ').trim();
  if (plain.length <= SPEAKER_NOTES_LENGTH_AT_MOST) return plain;
  return `${plain.slice(0, SPEAKER_NOTES_LENGTH_AT_MOST - 1)}…`;
}

function withLength(scene) {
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
  const planItem = findPlanItem(context, item);
  return groupScreenshotsByPage(item.files).map((group) => {
    const hasBefore = Boolean(group.desktop.before || group.phone.before);
    const pagePath = describePagePath(group.page, planItem);
    const proves =
      planItem?.proves ??
      `Screenshots of ${pagePath}, taken on this PR by tools/pr-screenshots.sh, though its showcase plan did not list them.`;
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
  const chapters = context.evidenceData[files.chapters] ?? [];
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
  return chunk(requests, REQUESTS_PER_SCENE).map((requestsShown, part) =>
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
  const after = describeStatus(request.after);
  const before = describeStatus(request.before);
  const change =
    before === after ? `${after}, as before` : `${after}, was ${before}`;
  return `${request.name}: ${request.method} ${request.path} answers ${change}.`;
}

function describeStatus(exchange) {
  return exchange.errorCode
    ? `${exchange.status} ${exchange.errorCode}`
    : String(exchange.status);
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
  const safetyItems = (context.plan?.evidence ?? []).filter(
    (planItem) => planItem.kind === 'safety',
  );
  return safetyItems.map((planItem) =>
    createScene({
      id: planItem.id,
      act: ACTS.proof,
      layout: 'safety',
      onScreen: makeHeadline(planItem.proves, ON_SCREEN_WORDS_AT_MOST),
      narration: `${planItem.details.invariant} Proven by ${planItem.details.provenBy.join('; ')}.`,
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
      },
    }),
  );
}

function buildVerifiedScenes(context) {
  const bullets = readBullets(
    readSection(context.pullRequest.body, 'Verified locally'),
  ).filter(isCheckBullet);
  if (bullets.length === 0) return [];
  const gateBullet = bullets.find(isGateCheck) ?? null;
  const checks = bullets
    .filter((bullet) => bullet !== gateBullet)
    .map(describeCheck);
  const gate = gateBullet ? firstSentence(dropBoldLead(gateBullet)) : null;
  const parts = checks.length === 0 ? [[]] : chunk(checks, CHECKS_PER_SCENE);
  return parts.map((checksShown, part) =>
    createScene({
      id: `verified${part === 0 ? '' : `-${part + 1}`}`,
      act: ACTS.proof,
      layout: 'verified',
      onScreen: gate
        ? 'The gate passes, and it was checked for real'
        : 'Checked for real',
      narration: [
        part === 0 && gate ? `The gate: ${gate}` : '',
        ...checksShown.map((check) => `${check.lead} ${check.detail}`),
      ]
        .filter((sentence) => sentence !== '')
        .join(' '),
      evidence: [referToPullRequest(context, 'Verified locally')],
      content: { gate: part === 0 ? gate : null, checks: checksShown },
    }),
  );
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
    lead: toPlainText(lead ?? firstSentence(bullet)).replace(/[.:]$/, ''),
    detail: lead ? firstSentence(rest.split('\n')[0]) : '',
    isBench: BENCH_RUN.test(bullet),
  };
}

function firstSentence(markdown) {
  return splitSentences(toPlainText(markdown))[0] ?? '';
}

function buildReviewScenes(context) {
  const findings = listHardeningFindings(context.comments);
  if (findings.length === 0) return [];
  const onScreen = describeFindingCount(findings);
  return chunk(findings, FINDINGS_PER_SCENE).map((findingsShown, part, parts) =>
    createScene({
      id: `review${part === 0 ? '' : `-${part + 1}`}`,
      act: ACTS.hardened,
      layout: 'review',
      onScreen,
      narration: findingsShown.map(narrateFinding).join(' '),
      evidence: [...new Set(findingsShown.map((finding) => finding.round))].map(
        (round) => ({
          id: `review-round-${round}`,
          kind: 'review',
          commit: null,
          isStale: false,
        }),
      ),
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
        steps: steps.map((step) => limitWords(step, NEXT_STEP_WORDS_AT_MOST)),
      },
    }),
  ];
}

function chunk(list, size) {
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

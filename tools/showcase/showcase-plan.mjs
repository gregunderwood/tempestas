import { HISTORY_DAYS } from '../lib/history-window.mjs';
import { listKnownScenarioNames } from './sandbox-scenarios.mjs';

export const PLAN_MARKER = '<!-- showcase-plan -->';
export const PLAN_FENCE_TAG = 'json showcase-plan';
export const PLAN_VERSION = 1;

export const EVIDENCE_KINDS = [
  'screenshots',
  'walkthrough',
  'api-examples',
  'red-green',
  'event-timeline',
  'scenario-comparison',
  'safety',
  'terminal',
];
export const CAPTURE_TIMINGS = ['pre-review', 'now'];
export const SCREENSHOT_MODES = ['before-after', 'after-only'];
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export const STUB_SETUP_PREFIX = 'Stub:';
const STUBBED_STATE_TOOL = "The smoke test's stubbed API";

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const WALKTHROUGH_SCRIPT =
  /^apps\/web-e2e\/src\/walkthroughs\/[\w-]+\.walk\.ts$/;
const LOOKS_LIKE_PATH = /^[\w./-]+\/[\w.-]+$/;
const VITEST_SPEC = /\.spec\.ts$/;
const API_PATH_PREFIX = '/api/';
const PLAN_FENCE = new RegExp(
  '```' + PLAN_FENCE_TAG + '\\s*\\r?\\n([\\s\\S]*?)\\r?\\n```',
);

const KIND_LABELS = {
  screenshots: 'Screenshots',
  walkthrough: 'Walkthrough',
  'api-examples': 'API examples',
  'red-green': 'Red-green proof',
  'event-timeline': 'Event timeline',
  'scenario-comparison': 'Scenario comparison',
  safety: 'Safety',
  terminal: 'Terminal',
};

const CAPTURE_TIMING_LABELS = {
  'pre-review': 'before review',
  now: '**now**, before building',
};

const DETAILS_KEYS = {
  screenshots: ['pages', 'mode', 'history'],
  walkthrough: ['script'],
  'api-examples': ['requests'],
  'red-green': ['specs'],
  safety: ['invariant', 'provenBy'],
  'event-timeline': [],
  'scenario-comparison': ['scenarios'],
  terminal: [],
};
const PLAN_KEYS = [
  'version',
  'issue',
  'audience',
  'noShowcase',
  'story',
  'evidence',
  'buildObligations',
];
const STORY_KEYS = ['before', 'change', 'why'];
const EVIDENCE_ITEM_KEYS = [
  'id',
  'kind',
  'proves',
  'setup',
  'capture',
  'details',
];
const API_REQUEST_KEYS = ['name', 'method', 'path', 'body', 'expectStatus'];
const ROUTE_PATTERN_SEGMENT = /(^|\/)(:[^/]*|\{[^}]*\})(\/|$)/;

const DETAILS_CHECKERS = {
  screenshots: checkScreenshotDetails,
  walkthrough: checkWalkthroughDetails,
  'api-examples': checkApiExampleDetails,
  'red-green': checkRedGreenDetails,
  safety: checkSafetyDetails,
  'scenario-comparison': checkScenarioComparisonDetails,
};

const CAPTURE_TOOLS = {
  screenshots: '`tools/pr-screenshots.sh`',
  walkthrough: 'The walkthrough recorder',
  'api-examples': '`tools/showcase/api-capture`',
  'red-green': '`tools/showcase/red-green`',
  'event-timeline': 'The walkthrough recorder',
  'scenario-comparison': '`tools/showcase/scenarios`',
  safety: 'Written up by hand',
  terminal: 'Captured by hand',
};

const DETAILS_DESCRIBERS = {
  screenshots: describeScreenshots,
  walkthrough: (details) => `the scenes in \`${details.script}\``,
  'api-examples': describeApiExamples,
  'red-green': (details) =>
    `${formatCodeList(details.specs)} fail at the merge-base and pass at head`,
  safety: describeSafety,
  'event-timeline': () =>
    'socket and MQTT events in order, during the walkthrough',
  'scenario-comparison': (details) =>
    `${formatCodeList(details.scenarios)} played on the merge-base and on head, side by side`,
  terminal: () => 'the commands and their output',
};

export function validatePlan(plan) {
  if (!isPlainObject(plan)) return ['the plan must be a JSON object'];
  return [
    ...checkPlanHeader(plan),
    ...checkStory(plan.story),
    ...checkEvidenceList(plan),
    ...checkBuildObligations(plan.buildObligations),
  ];
}

export function assertValidPlan(plan) {
  const problems = validatePlan(plan);
  if (problems.length > 0) {
    throw new Error(
      `the showcase plan is not valid:\n- ${problems.join('\n- ')}`,
    );
  }
  return plan;
}

export function renderPlanComment(plan) {
  assertValidPlan(plan);
  const readableSections = plan.noShowcase
    ? renderNoShowcase(plan)
    : renderShowcase(plan);
  return (
    [PLAN_MARKER, ...readableSections, renderPlanJson(plan)].join('\n\n') + '\n'
  );
}

export function parsePlanComment(commentBody) {
  if (!isPlanComment(commentBody)) {
    throw new Error(`the comment does not start with ${PLAN_MARKER}`);
  }
  const fence = PLAN_FENCE.exec(commentBody);
  if (!fence) {
    throw new Error(`the plan comment has no \`\`\`${PLAN_FENCE_TAG} block`);
  }
  return assertValidPlan(parsePlanJson(fence[1]));
}

function parsePlanJson(planJson) {
  try {
    return JSON.parse(planJson);
  } catch (error) {
    throw new Error(`the plan comment's JSON cannot be read: ${error.message}`);
  }
}

export function isPlanComment(commentBody) {
  return commentBody.trimStart().startsWith(PLAN_MARKER);
}

export function findPlanComment(comments) {
  return comments.find((comment) => isPlanComment(comment.body)) ?? null;
}

export function isStubbedState(item) {
  return item.setup.startsWith(STUB_SETUP_PREFIX);
}

function checkPlanHeader(plan) {
  const problems = findUnexpectedKeys(plan, PLAN_KEYS, 'the plan');
  if (plan.version !== PLAN_VERSION) {
    problems.push(`version must be ${PLAN_VERSION}`);
  }
  if (!Number.isInteger(plan.issue) || plan.issue < 1) {
    problems.push('issue must be a positive issue number');
  }
  if (!isFilledString(plan.audience)) {
    problems.push('audience must say who the showcase is for');
  }
  if (typeof plan.noShowcase !== 'boolean') {
    problems.push('noShowcase must be true or false');
  }
  return problems;
}

function checkStory(story) {
  if (!isPlainObject(story)) return ['story must have before, change and why'];
  return [
    ...findUnexpectedKeys(story, STORY_KEYS, 'story'),
    ...STORY_KEYS.filter((part) => !isFilledString(story[part])).map(
      (part) => `story.${part} must be a sentence`,
    ),
  ];
}

function checkEvidenceList(plan) {
  if (!Array.isArray(plan.evidence)) return ['evidence must be a list'];
  if (plan.noShowcase === true && plan.evidence.length > 0) {
    return ['a plan with noShowcase lists no evidence'];
  }
  if (plan.noShowcase === false && plan.evidence.length === 0) {
    return ['a showcase needs at least one evidence item, or noShowcase'];
  }
  return [
    ...findRepeatedIds(plan.evidence),
    ...plan.evidence.flatMap(checkEvidenceItem),
  ];
}

function findRepeatedIds(evidence) {
  const ids = evidence.map((item) => item?.id).filter(isFilledString);
  const repeatedIds = ids.filter(
    (id, position) => ids.indexOf(id) !== position,
  );
  return [...new Set(repeatedIds)].map(
    (id) => `evidence id "${id}" is used more than once`,
  );
}

function checkEvidenceItem(item, position) {
  const label = `evidence[${position}]${isFilledString(item?.id) ? ` (${item.id})` : ''}`;
  if (!isPlainObject(item)) return [`${label} must be an object`];
  const problems = findUnexpectedKeys(item, EVIDENCE_ITEM_KEYS, label);
  if (!isFilledString(item.id) || !KEBAB_CASE.test(item.id)) {
    problems.push(`${label}: id must be kebab-case, such as send-walkthrough`);
  }
  if (!EVIDENCE_KINDS.includes(item.kind)) {
    problems.push(`${label}: kind must be one of ${EVIDENCE_KINDS.join(', ')}`);
  }
  if (!isFilledString(item.proves)) {
    problems.push(`${label}: proves must say what it proves`);
  }
  if (typeof item.setup !== 'string') {
    problems.push(`${label}: setup must be a string, empty if none is needed`);
  }
  if (!CAPTURE_TIMINGS.includes(item.capture)) {
    problems.push(
      `${label}: capture must be one of ${CAPTURE_TIMINGS.join(', ')}`,
    );
  }
  if (!isPlainObject(item.details)) {
    problems.push(
      `${label}: details must be an object, {} if the kind needs none`,
    );
    return problems;
  }
  if (!EVIDENCE_KINDS.includes(item.kind)) return problems;
  const checkDetails = DETAILS_CHECKERS[item.kind];
  const detailProblems = [
    ...findUnexpectedKeys(item.details, DETAILS_KEYS[item.kind], 'details'),
    ...(checkDetails ? checkDetails(item.details) : []),
  ];
  return [
    ...problems,
    ...detailProblems.map((problem) => `${label}: ${problem}`),
  ];
}

function checkScreenshotDetails(details) {
  const problems = [];
  if (!isListOfFilledStrings(details.pages)) {
    problems.push('details.pages must list at least one page path');
  } else if (details.pages.some(isRoutePattern)) {
    problems.push(
      'details.pages must be concrete paths, such as nodes/sim-pi, not route patterns',
    );
  }
  if (!SCREENSHOT_MODES.includes(details.mode)) {
    problems.push(`details.mode must be one of ${SCREENSHOT_MODES.join(', ')}`);
  }
  if (typeof details.history !== 'boolean') {
    problems.push('details.history must be true or false');
  }
  return problems;
}

function checkWalkthroughDetails(details) {
  if (
    isFilledString(details.script) &&
    WALKTHROUGH_SCRIPT.test(details.script)
  ) {
    return [];
  }
  return [
    'details.script must be apps/web-e2e/src/walkthroughs/<name>.walk.ts',
  ];
}

function checkApiExampleDetails(details) {
  if (!Array.isArray(details.requests) || details.requests.length === 0) {
    return ['details.requests must list at least one request'];
  }
  return details.requests.flatMap(checkApiRequest);
}

function checkApiRequest(request, position) {
  const label = `details.requests[${position}]`;
  if (!isPlainObject(request)) return [`${label} must be an object`];
  const problems = findUnexpectedKeys(request, API_REQUEST_KEYS, label);
  if (!isFilledString(request.name)) problems.push(`${label}: name is missing`);
  if (!HTTP_METHODS.includes(request.method)) {
    problems.push(`${label}: method must be one of ${HTTP_METHODS.join(', ')}`);
  }
  if (
    !isFilledString(request.path) ||
    !request.path.startsWith(API_PATH_PREFIX)
  ) {
    problems.push(`${label}: path must start with ${API_PATH_PREFIX}`);
  }
  if (request.body !== undefined && !isPlainObject(request.body)) {
    problems.push(`${label}: body must be an object when given`);
  }
  if (!isHttpStatus(request.expectStatus)) {
    problems.push(`${label}: expectStatus must be an HTTP status code`);
  }
  return problems;
}

function checkRedGreenDetails(details) {
  const areSpecs =
    isListOfFilledStrings(details.specs) &&
    details.specs.every((spec) => VITEST_SPEC.test(spec));
  return areSpecs ? [] : ['details.specs must list Vitest *.spec.ts files'];
}

function checkScenarioComparisonDetails(details) {
  if (!isListOfFilledStrings(details.scenarios)) {
    return ['details.scenarios must list at least one scenario name'];
  }
  const knownNames = listKnownScenarioNames();
  const unknownNames = details.scenarios.filter(
    (name) => !knownNames.includes(name),
  );
  if (unknownNames.length === 0) return [];
  return [
    `details.scenarios names ${formatCodeList(unknownNames)}, but tools/sandbox/scenarios has only ${knownNames.join(', ')}`,
  ];
}

function checkSafetyDetails(details) {
  const problems = [];
  if (!isFilledString(details.invariant)) {
    problems.push('details.invariant must state the safety property');
  }
  if (!isListOfFilledStrings(details.provenBy)) {
    problems.push(
      'details.provenBy must list the specs or bench runs that prove it',
    );
  }
  return problems;
}

function checkBuildObligations(buildObligations) {
  return isListOfStrings(buildObligations)
    ? []
    : ['buildObligations must be a list of sentences, empty if none'];
}

function renderShowcase(plan) {
  return [
    '## Showcase plan',
    `For ${plan.audience}. Decided before building, so the implementation builds what the evidence needs.`,
    renderStory(plan.story),
    '### Evidence',
    renderEvidenceTable(plan.evidence),
    '### Capture now',
    renderCaptureNow(plan.evidence),
    '### Build obligations',
    renderBulletList(
      plan.buildObligations,
      'None: the evidence needs nothing beyond the change itself.',
    ),
  ];
}

function renderNoShowcase(plan) {
  return [
    '## Showcase plan: no showcase',
    `For ${plan.audience}. This change has nothing to show beyond its diff and the gate, so no evidence is captured.`,
    renderStory(plan.story),
  ];
}

function renderStory(story) {
  return [
    `**Before:** ${story.before}`,
    `**The change:** ${story.change}`,
    `**Why it matters:** ${story.why}`,
  ].join('\n\n');
}

function renderEvidenceTable(evidence) {
  const rows = evidence.map((item) =>
    [
      `\`${item.id}\``,
      KIND_LABELS[item.kind],
      item.proves,
      describeCapture(item),
      item.setup === '' ? 'None' : item.setup,
      CAPTURE_TIMING_LABELS[item.capture],
    ]
      .map(escapeTableCell)
      .join(' | '),
  );
  return [
    '| Id | Kind | Proves | Captured by | Setup | When |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${row} |`),
  ].join('\n');
}

function renderCaptureNow(evidence) {
  const capturedNow = evidence
    .filter((item) => item.capture === 'now')
    .map((item) => `\`${item.id}\`: ${item.proves}`);
  return renderBulletList(
    capturedNow,
    'Nothing: every before state can be rebuilt from the merge-base.',
  );
}

function renderBulletList(lines, whenEmpty) {
  if (lines.length === 0) return whenEmpty;
  return lines.map((line) => `- ${line}`).join('\n');
}

function renderPlanJson(plan) {
  return [
    '<details><summary>The plan as JSON, read by the capture tools</summary>',
    '',
    '```' + PLAN_FENCE_TAG,
    JSON.stringify(plan, null, 2),
    '```',
    '',
    '</details>',
  ].join('\n');
}

function describeCapture(item) {
  const tool = isStubbedState(item)
    ? STUBBED_STATE_TOOL
    : CAPTURE_TOOLS[item.kind];
  return `${tool}: ${DETAILS_DESCRIBERS[item.kind](item.details)}`;
}

function describeScreenshots(details) {
  const mode =
    details.mode === 'after-only' ? 'after only' : 'before and after';
  const history = details.history
    ? `, with ${HISTORY_DAYS} days of seeded history`
    : '';
  return `${formatCodeList(details.pages)} at desktop and phone, ${mode}${history}`;
}

function describeApiExamples(details) {
  return details.requests
    .map(
      (request) =>
        `\`${request.method} ${request.path}\` → ${request.expectStatus}`,
    )
    .join('<br>');
}

function describeSafety(details) {
  return `${details.invariant} Proven by ${details.provenBy.map(formatIfPath).join(', ')}.`;
}

function formatCodeList(entries) {
  return entries.map((entry) => `\`${entry}\``).join(', ');
}

function formatIfPath(proof) {
  return LOOKS_LIKE_PATH.test(proof) ? `\`${proof}\`` : proof;
}

function escapeTableCell(text) {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function findUnexpectedKeys(candidate, allowedKeys, label) {
  return Object.keys(candidate)
    .filter((key) => !allowedKeys.includes(key))
    .map((key) =>
      allowedKeys.length === 0
        ? `${label} must be {} for this kind, but has ${key}`
        : `${label} has ${key}, but takes only ${allowedKeys.join(', ')}`,
    );
}

function isRoutePattern(pagePath) {
  return ROUTE_PATTERN_SEGMENT.test(pagePath);
}

function isPlainObject(candidate) {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    !Array.isArray(candidate)
  );
}

function isFilledString(candidate) {
  return typeof candidate === 'string' && candidate.trim() !== '';
}

function isListOfStrings(candidate) {
  return (
    Array.isArray(candidate) &&
    candidate.every((entry) => typeof entry === 'string')
  );
}

function isListOfFilledStrings(candidate) {
  return (
    Array.isArray(candidate) &&
    candidate.length > 0 &&
    candidate.every(isFilledString)
  );
}

function isHttpStatus(candidate) {
  return Number.isInteger(candidate) && candidate >= 100 && candidate <= 599;
}

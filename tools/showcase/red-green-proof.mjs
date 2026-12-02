import { relative } from 'node:path';

export const RED_GREEN_MARKER = '<!-- showcase-red-green -->';
export const RED_GREEN_KIND = 'red-green';

export const VERDICTS = {
  proven: 'proven',
  provenByLoadFailure: 'proven-by-load-failure',
  passesAtBase: 'passes-at-base',
  notRunAtBase: 'not-run-at-base',
  failsAtHead: 'fails-at-head',
};

const PROVEN_VERDICTS = [VERDICTS.proven, VERDICTS.provenByLoadFailure];

const VERDICT_LABELS = {
  [VERDICTS.proven]: 'Proven: red at the base, green at head',
  [VERDICTS.provenByLoadFailure]:
    'Red only because it does not load at the base, green at head: check the load error says what this PR adds',
  [VERDICTS.notRunAtBase]:
    '**Proves nothing: Vitest ran no such spec at the base**',
  [VERDICTS.passesAtBase]: '**Proves nothing: it already passes at the base**',
  [VERDICTS.failsAtHead]: '**Error: it fails at head**',
};

const ANSI_ESCAPE = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');
const FAILURE_MESSAGE_MAX_LENGTH = 200;
const FAILURES_LISTED_AT_MOST = 10;

export function summarizeVitestReport(report, checkoutRoot) {
  return Object.fromEntries(
    report.testResults.map((fileResult) => [
      relative(checkoutRoot, fileResult.name),
      {
        loadError: describeLoadError(fileResult),
        tests: fileResult.assertionResults.map((assertion) => ({
          name: assertion.fullName,
          status: assertion.status,
          failure:
            assertion.status === 'failed'
              ? shortenFailure(assertion.failureMessages.join('\n'))
              : null,
        })),
      },
    ]),
  );
}

function describeLoadError(fileResult) {
  const didNotLoad =
    fileResult.status === 'failed' && fileResult.assertionResults.length === 0;
  return didNotLoad
    ? shortenFailure(fileResult.message || 'no tests ran')
    : null;
}

export function shortenFailure(message) {
  const firstLine =
    message
      .replace(ANSI_ESCAPE, '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ?? '';
  return firstLine.length <= FAILURE_MESSAGE_MAX_LENGTH
    ? firstLine
    : `${firstLine.slice(0, FAILURE_MESSAGE_MAX_LENGTH - 1)}…`;
}

export function isRed(specRun) {
  return specRun.loadError !== null || listFailingTests(specRun).length > 0;
}

export function isGreen(specRun) {
  return !isRed(specRun) && countPassingTests(specRun) > 0;
}

// A run is null when Vitest's report does not mention the spec, as when its project does not include it.
export function judgeSpec(baseRun, headRun) {
  if (headRun === null || !isGreen(headRun)) return VERDICTS.failsAtHead;
  if (baseRun === null) return VERDICTS.notRunAtBase;
  if (!isRed(baseRun)) return VERDICTS.passesAtBase;
  if (baseRun.loadError !== null) return VERDICTS.provenByLoadFailure;
  return VERDICTS.proven;
}

export function isProofComplete(proof) {
  return proof.items.every((item) =>
    item.specs.every((spec) => PROVEN_VERDICTS.includes(spec.verdict)),
  );
}

export function buildProofItem(item, baseRunsBySpec, headRunsBySpec) {
  return {
    id: item.id,
    proves: item.proves,
    specs: item.specs.map((spec) => {
      const base = baseRunsBySpec[spec] ?? null;
      const head = headRunsBySpec[spec] ?? null;
      return { spec, verdict: judgeSpec(base, head), base, head };
    }),
  };
}

function listFailingTests(specRun) {
  return specRun.tests.filter((test) => test.status === 'failed');
}

function countPassingTests(specRun) {
  return specRun.tests.filter((test) => test.status === 'passed').length;
}

export function summarizeProofItem(item) {
  return item.specs
    .map(
      (spec) =>
        `${spec.spec}: ${describeRun(spec.base)} at the base, ${describeRun(spec.head)} at head`,
    )
    .join('; ');
}

export function buildRedGreenManifestItems(proof, dataUrl) {
  return proof.items.map((item) => ({
    id: item.id,
    kind: RED_GREEN_KIND,
    commit: proof.head,
    capturedAt: proof.capturedAt,
    commentMarker: RED_GREEN_MARKER,
    files: dataUrl ? { data: dataUrl } : {},
    summary: summarizeProofItem(item),
  }));
}

export function renderRedGreenComment(proof, { dataUrl } = {}) {
  const lines = [
    RED_GREEN_MARKER,
    '## Red-green proof',
    '',
    `Each spec, as it is at head, was copied into a worktree at the merge-base, \`${shortCommit(proof.base)}\`, and run there with its project's Vitest config. It was then run at this PR's head, \`${shortCommit(proof.head)}\`. Failing at the base and passing at head shows the spec catches what this PR fixes. Run by \`tools/showcase/red-green.sh\`.${dataUrl ? ` Every test's result: [red-green.json](${dataUrl}).` : ''}`,
  ];
  for (const item of proof.items) {
    lines.push('', `### \`${item.id}\``, '', item.proves);
    for (const spec of item.specs) {
      lines.push('', ...renderSpec(spec, proof));
    }
  }
  return lines.join('\n') + '\n';
}

function renderSpec(spec, proof) {
  return [
    `#### \`${spec.spec}\``,
    '',
    VERDICT_LABELS[spec.verdict],
    '',
    `| | Base, \`${shortCommit(proof.base)}\` | Head, \`${shortCommit(proof.head)}\` |`,
    '| --- | --- | --- |',
    `| Result | ${describeRun(spec.base)} | ${describeRun(spec.head)} |`,
    ...renderProblems('At the base', spec.base),
    ...renderProblems('At head', spec.head),
  ];
}

function renderProblems(sideLabel, specRun) {
  if (specRun === null) return [];
  if (specRun.loadError !== null) {
    return [
      '',
      `${sideLabel}, the spec does not load: \`${escapeBackticks(specRun.loadError)}\``,
    ];
  }
  const failingTests = listFailingTests(specRun);
  if (failingTests.length === 0) return [];
  const listed = failingTests
    .slice(0, FAILURES_LISTED_AT_MOST)
    .map((test) => `- **${test.name}**: \`${escapeBackticks(test.failure)}\``);
  const hiddenCount = failingTests.length - listed.length;
  const more = hiddenCount > 0 ? [`- and ${hiddenCount} more`] : [];
  return ['', `${sideLabel}, failing:`, '', ...listed, ...more];
}

export function describeRun(specRun) {
  if (specRun === null) return 'not run';
  if (specRun.loadError !== null) return 'does not load';
  const failingCount = listFailingTests(specRun).length;
  const total = specRun.tests.length;
  if (failingCount > 0) return `${failingCount} of ${total} tests fail`;
  return `${countPassingTests(specRun)} of ${total} tests pass`;
}

function escapeBackticks(text) {
  return text.replaceAll('`', "'");
}

function shortCommit(commit) {
  return commit.slice(0, 7);
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAN_MARKER,
  findPlanComment,
  parsePlanComment,
  renderPlanComment,
  validatePlan,
} from './showcase-plan.mjs';

function buildPlan(overrides = {}) {
  return {
    version: 1,
    issue: 244,
    audience: 'developers and product owners',
    noShowcase: false,
    story: {
      before: 'Configuring a node meant calling the API by hand.',
      change: 'The node page sends its configuration behind a confirmation.',
      why: 'Claiming a relay line is a safety act.',
    },
    evidence: [buildScreenshots()],
    buildObligations: [],
    ...overrides,
  };
}

function buildScreenshots(overrides = {}) {
  return {
    id: 'configuration-card',
    kind: 'screenshots',
    proves: 'The node page shows each line and its cut-off level.',
    setup: '',
    capture: 'pre-review',
    details: { pages: ['nodes/sim-pi'], mode: 'before-after', history: false },
    ...overrides,
  };
}

function buildEvidenceOfEveryKind() {
  return [
    buildScreenshots(),
    {
      id: 'send-walkthrough',
      kind: 'walkthrough',
      proves: 'An operator sends a configuration.',
      setup: 'The fake stack.',
      capture: 'pre-review',
      details: {
        script: 'apps/web-e2e/src/walkthroughs/node-configuration.walk.ts',
      },
    },
    {
      id: 'configuration-api',
      kind: 'api-examples',
      proves: 'The API refuses what the card did not show.',
      setup: '',
      capture: 'pre-review',
      details: {
        requests: [
          {
            name: 'Send',
            method: 'POST',
            path: '/api/nodes/{sim-pi}/configuration',
            body: { lines: [] },
            expectStatus: 202,
          },
        ],
      },
    },
    {
      id: 'stale-sensor-fix',
      kind: 'red-green',
      proves: 'The spec catches the bug.',
      setup: '',
      capture: 'pre-review',
      details: { specs: ['apps/server/src/app/rules/rules.service.spec.ts'] },
    },
    {
      id: 'nothing-sent-unseen',
      kind: 'safety',
      proves: 'Only seen lines are claimed.',
      setup: '',
      capture: 'pre-review',
      details: {
        invariant: 'No line is claimed unseen.',
        provenBy: [
          'apps/server/src/app/nodes/node-configurations.service.spec.ts',
          'a bench run',
        ],
      },
    },
    {
      id: 'send-events',
      kind: 'event-timeline',
      proves: 'Events in order.',
      setup: '',
      capture: 'pre-review',
      details: {},
    },
    {
      id: 'cold-snap',
      kind: 'scenario-comparison',
      proves: 'Less runtime.',
      setup: '',
      capture: 'pre-review',
      details: { scenarios: ['cold-snap'] },
    },
    {
      id: 'box-before',
      kind: 'terminal',
      proves: 'The box before.',
      setup: 'taldain',
      capture: 'now',
      details: {},
    },
  ];
}

function buildNoShowcasePlan() {
  return buildPlan({
    issue: 86,
    noShowcase: true,
    evidence: [],
    story: {
      before: 'Nx in a worktree could check the main checkout.',
      change: 'AGENTS.md says how to override the workspace root.',
      why: 'A gate that checks the wrong tree passes falsely.',
    },
  });
}

describe('validatePlan', () => {
  it('accepts a plan with an item of every kind', () => {
    assert.deepEqual(
      validatePlan(buildPlan({ evidence: buildEvidenceOfEveryKind() })),
      [],
    );
  });

  it('accepts a plan that says there is no showcase', () => {
    assert.deepEqual(validatePlan(buildNoShowcasePlan()), []);
  });

  it('refuses a kind the capture tools do not know', () => {
    const problems = validatePlan(
      buildPlan({ evidence: [buildScreenshots({ kind: 'gif' })] }),
    );
    assert.match(problems.join('\n'), /kind must be one of screenshots/);
  });

  it('refuses an id that is not kebab-case', () => {
    const problems = validatePlan(
      buildPlan({ evidence: [buildScreenshots({ id: 'Configuration_Card' })] }),
    );
    assert.match(problems.join('\n'), /id must be kebab-case/);
  });

  it('refuses an id used twice, since the manifest matches items by id', () => {
    const problems = validatePlan(
      buildPlan({ evidence: [buildScreenshots(), buildScreenshots()] }),
    );
    assert.deepEqual(problems, [
      'evidence id "configuration-card" is used more than once',
    ]);
  });

  it('reports an id used three times once, and ignores items without an id', () => {
    const withoutId = buildScreenshots();
    delete withoutId.id;
    const problems = validatePlan(
      buildPlan({
        evidence: [
          buildScreenshots(),
          buildScreenshots(),
          buildScreenshots(),
          withoutId,
          { ...withoutId },
        ],
      }),
    );
    assert.equal(
      problems.filter((problem) => problem.includes('more than once')).length,
      1,
    );
    assert.doesNotMatch(problems.join('\n'), /"undefined"/);
  });

  it('refuses a details key its kind does not take, such as a misspelling', () => {
    const misspelt = buildScreenshots({
      details: {
        pages: ['nodes/sim-pi'],
        mode: 'before-after',
        history: false,
        histroy: true,
      },
    });
    assert.deepEqual(validatePlan(buildPlan({ evidence: [misspelt] })), [
      'evidence[0] (configuration-card): details has histroy, but takes only pages, mode, history',
    ]);
  });

  it('refuses details on a kind that takes none', () => {
    const terminal = buildEvidenceOfEveryKind()[7];
    terminal.details = { pages: ['x'] };
    assert.match(
      validatePlan(buildPlan({ evidence: [terminal] })).join('\n'),
      /details must be \{\} for this kind, but has pages/,
    );
  });

  it('refuses a scenario comparison that names no scenarios', () => {
    const scenarioComparison = buildEvidenceOfEveryKind()[6];
    for (const details of [{}, { scenarios: [] }, { scenarios: 'cold-snap' }]) {
      scenarioComparison.details = details;
      assert.deepEqual(
        validatePlan(buildPlan({ evidence: [scenarioComparison] })),
        [
          'evidence[0] (cold-snap): details.scenarios must list at least one scenario name',
        ],
      );
    }
  });

  it('accepts a scenario this checkout lacks, since the issue may add it', () => {
    const scenarioComparison = buildEvidenceOfEveryKind()[6];
    scenarioComparison.details = { scenarios: ['cold-snap', 'heat-wave'] };
    assert.deepEqual(
      validatePlan(buildPlan({ evidence: [scenarioComparison] })),
      [],
    );
  });

  it('refuses a key an API request does not take', () => {
    const apiExamples = buildEvidenceOfEveryKind()[2];
    apiExamples.details.requests[0].headers = {};
    assert.match(
      validatePlan(buildPlan({ evidence: [apiExamples] })).join('\n'),
      /requests\[0\] has headers/,
    );
  });

  it('refuses a screenshot page written as a route pattern, which cannot be shot', () => {
    for (const pattern of ['nodes/:slug', 'nodes/{sim-pi}']) {
      const problems = validatePlan(
        buildPlan({
          evidence: [
            buildScreenshots({
              details: { pages: [pattern], mode: 'after-only', history: false },
            }),
          ],
        }),
      );
      assert.match(problems.join('\n'), /concrete paths/);
    }
  });

  it('refuses a key the plan, its story or an evidence item does not take', () => {
    const plan = buildPlan({
      captureNow: [],
      story: { ...buildPlan().story, moral: 'x' },
      evidence: [buildScreenshots({ setpu: 'oops' })],
    });
    assert.deepEqual(validatePlan(plan), [
      'the plan has captureNow, but takes only version, issue, audience, noShowcase, story, evidence, buildObligations',
      'story has moral, but takes only before, change, why',
      'evidence[0] (configuration-card) has setpu, but takes only id, kind, proves, setup, capture, details',
    ]);
  });

  it('refuses a missing required field', () => {
    const itemWithoutProves = buildScreenshots();
    delete itemWithoutProves.proves;
    const problems = validatePlan(buildPlan({ evidence: [itemWithoutProves] }));
    assert.match(problems.join('\n'), /proves must say what it proves/);
  });

  it('refuses a capture timing other than pre-review or now', () => {
    const problems = validatePlan(
      buildPlan({ evidence: [buildScreenshots({ capture: 'later' })] }),
    );
    assert.match(problems.join('\n'), /capture must be one of pre-review, now/);
  });

  it('refuses screenshot details that tools/pr-screenshots.sh cannot take', () => {
    const problems = validatePlan(
      buildPlan({
        evidence: [
          buildScreenshots({ details: { pages: [], mode: 'sideways' } }),
        ],
      }),
    );
    assert.equal(problems.length, 3);
  });

  it('refuses a walkthrough script outside the walkthroughs folder', () => {
    const walkthrough = buildEvidenceOfEveryKind()[1];
    walkthrough.details.script = 'apps/web-e2e/src/stack/node-update.cy.ts';
    assert.match(
      validatePlan(buildPlan({ evidence: [walkthrough] })).join('\n'),
      /walkthroughs/,
    );
  });

  it('refuses an API request that is not under /api/ or has no status', () => {
    const apiExamples = buildEvidenceOfEveryKind()[2];
    apiExamples.details.requests = [
      { name: 'Send', method: 'SEND', path: '/nodes' },
    ];
    const problems = validatePlan(buildPlan({ evidence: [apiExamples] }));
    assert.equal(problems.length, 3);
  });

  it('refuses a red-green item that names no Vitest spec', () => {
    const redGreen = buildEvidenceOfEveryKind()[3];
    redGreen.details.specs = ['apps/agent-linux/tests/test_agent.py'];
    assert.match(
      validatePlan(buildPlan({ evidence: [redGreen] })).join('\n'),
      /spec\.ts/,
    );
  });

  it('refuses a safety item with nothing proving it', () => {
    const safety = buildEvidenceOfEveryKind()[4];
    safety.details.provenBy = [];
    assert.match(
      validatePlan(buildPlan({ evidence: [safety] })).join('\n'),
      /provenBy/,
    );
  });

  it('refuses a showcase with no evidence, and no showcase with evidence', () => {
    assert.match(
      validatePlan(buildPlan({ evidence: [] })).join('\n'),
      /at least one evidence item/,
    );
    assert.match(
      validatePlan(buildPlan({ noShowcase: true })).join('\n'),
      /noShowcase lists no evidence/,
    );
  });

  it('refuses a plan without its story', () => {
    assert.deepEqual(
      validatePlan(buildPlan({ story: { before: 'x', change: '' } })),
      ['story.change must be a sentence', 'story.why must be a sentence'],
    );
  });
});

describe('renderPlanComment', () => {
  it('starts with the marker, so a rerun finds and updates the same comment', () => {
    assert.ok(renderPlanComment(buildPlan()).startsWith(`${PLAN_MARKER}\n`));
  });

  it('puts the readable sections before the JSON', () => {
    const comment = renderPlanComment(
      buildPlan({ evidence: buildEvidenceOfEveryKind() }),
    );
    const headings = [
      '## Showcase plan',
      '### Evidence',
      '### Capture now',
      '### Build obligations',
      '```json showcase-plan',
    ];
    const positions = headings.map((heading) => comment.indexOf(heading));
    assert.ok(positions.every((position) => position > 0));
    assert.deepEqual(
      [...positions].sort((first, second) => first - second),
      positions,
    );
  });

  it('lists each evidence item in the table with the tool that captures it', () => {
    const comment = renderPlanComment(
      buildPlan({ evidence: buildEvidenceOfEveryKind() }),
    );
    assert.match(
      comment,
      /\| `configuration-card` \| Screenshots \|.*`tools\/pr-screenshots.sh`: `nodes\/sim-pi` at desktop and phone, before and after/,
    );
    assert.match(
      comment,
      /`POST \/api\/nodes\/\{sim-pi\}\/configuration` → 202/,
    );
    assert.match(
      comment,
      /\| `box-before` \| Terminal \|.*`tools\/showcase\/terminal.sh`: the commands and their output/,
    );
  });

  it('names the stubbed API as the tool for a state set up from a stub', () => {
    const stubbed = buildScreenshots({
      setup: 'Stub: the server answers as a follower.',
    });
    assert.match(
      renderPlanComment(buildPlan({ evidence: [stubbed] })),
      /The smoke test's stubbed API: `nodes\/sim-pi`/,
    );
  });

  it('lists what must be captured now, before building', () => {
    const comment = renderPlanComment(
      buildPlan({ evidence: buildEvidenceOfEveryKind() }),
    );
    assert.match(
      comment,
      /### Capture now\n\n- `box-before`: The box before\./,
    );
  });

  it('says so when nothing needs capturing now and nothing needs building', () => {
    const comment = renderPlanComment(buildPlan());
    assert.match(comment, /### Capture now\n\nNothing: every before state/);
    assert.match(comment, /### Build obligations\n\nNone:/);
  });

  it('keeps a pipe in a sentence from breaking the table', () => {
    const comment = renderPlanComment(
      buildPlan({ evidence: [buildScreenshots({ proves: 'on | off' })] }),
    );
    assert.match(comment, /on \\\| off/);
  });

  it('says there is no showcase for docs or refactor work, with no evidence sections', () => {
    const comment = renderPlanComment(buildNoShowcasePlan());
    assert.match(comment, /## Showcase plan: no showcase/);
    assert.doesNotMatch(comment, /### Evidence/);
  });

  it('refuses to render a plan that is not valid', () => {
    assert.throws(
      () => renderPlanComment(buildPlan({ version: 2 })),
      /version must be 1/,
    );
  });
});

describe('parsePlanComment', () => {
  it('reads back exactly the plan that was rendered', () => {
    const plan = buildPlan({
      evidence: buildEvidenceOfEveryKind(),
      buildObligations: ['A stub.'],
    });
    assert.deepEqual(parsePlanComment(renderPlanComment(plan)), plan);
  });

  it('reads a plan whose comment was saved from the browser with Windows line endings', () => {
    const plan = buildPlan();
    const savedFromBrowser = renderPlanComment(plan).replace(/\n/g, '\r\n');
    assert.deepEqual(parsePlanComment(savedFromBrowser), plan);
  });

  it('refuses a comment without the marker', () => {
    assert.throws(
      () => parsePlanComment('Looks good to me'),
      /does not start with/,
    );
  });

  it('refuses a plan comment whose JSON block is missing', () => {
    assert.throws(
      () => parsePlanComment(`${PLAN_MARKER}\n\nA plan in prose only.`),
      /no ```json showcase-plan block/,
    );
  });

  it('says it was the plan comment whose JSON could not be read', () => {
    const broken = renderPlanComment(buildPlan()).replace(
      '"version": 1,',
      '"version": 1,,',
    );
    assert.throws(
      () => parsePlanComment(broken),
      /the plan comment's JSON cannot be read:/,
    );
  });

  it('refuses a plan comment whose JSON was edited into something invalid', () => {
    const edited = renderPlanComment(buildPlan()).replace(
      '"pre-review"',
      '"someday"',
    );
    assert.throws(() => parsePlanComment(edited), /capture must be one of/);
  });
});

describe('findPlanComment', () => {
  it('finds the marked comment among the others', () => {
    const planComment = { id: 2, body: renderPlanComment(buildPlan()) };
    const comments = [
      { id: 1, body: `Quoting ${PLAN_MARKER} is not a plan` },
      planComment,
    ];
    assert.equal(findPlanComment(comments), planComment);
  });

  it('finds nothing on an issue without a plan', () => {
    assert.equal(
      findPlanComment([{ id: 1, body: 'Done when it works' }]),
      null,
    );
  });
});

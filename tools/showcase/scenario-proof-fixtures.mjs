import {
  VERDICT_STATUSES,
  buildComparison,
  buildScenarioManifestItems,
  renderScenariosComment,
} from './scenario-comparison.mjs';
import { HEAD, MEDIA, PLAN } from './storyboard-fixtures.mjs';

export const SCENARIO = 'burner-will-not-light';
export const SCENARIO_ITEM_ID = 'burner-will-not-light-scenario';
export const SAFETY_ITEM_ID = 'nothing-sent-unseen';
export const SCENARIO_PROOF = `tools/sandbox/scenario.sh ${SCENARIO}: the no-retained-command expectation passes on the branch`;
export const SCENARIOS_DATA_URL = `${MEDIA}/scenarios.json`;

const BASE_COMMIT = 'base0000000000000000000000000000000000000';
const SECONDS_PLAYED = 640;

export const HEAD_RESULTS = {
  passes: 'passes',
  fails: 'fails',
  unplayed: 'unplayed',
};

export function buildPlanProvenByScenario(proof = SCENARIO_PROOF) {
  const plan = structuredClone(PLAN);
  plan.evidence.find((item) => item.id === SAFETY_ITEM_ID).details.provenBy = [
    proof,
  ];
  plan.evidence.push({
    id: SCENARIO_ITEM_ID,
    kind: 'scenario-comparison',
    proves: `${SCENARIO} fails on main and passes on the branch.`,
    setup: '',
    capture: 'pre-review',
    details: { scenarios: [SCENARIO] },
  });
  return plan;
}

// Built by scenarios.sh's own functions, so the comparison, its manifest item and its comment have exactly the shape it writes.
export function buildScenarioCapture({ headResult, commit = HEAD }) {
  const comparison = buildComparison({
    items: [
      {
        id: SCENARIO_ITEM_ID,
        proves: `${SCENARIO} fails on main and passes on the branch.`,
        scenarios: [SCENARIO],
      },
    ],
    sidesByScenario: {
      [SCENARIO]: {
        base: buildSide('base', BASE_COMMIT, VERDICT_STATUSES.failed),
        head: buildHeadSide(headResult, commit),
      },
    },
    baseCommit: BASE_COMMIT,
    headCommit: commit,
    capturedAt: '2026-12-08T07:00:00Z',
  });
  const links = { dataUrl: SCENARIOS_DATA_URL, mediaUrl: MEDIA };
  return {
    comparison,
    item: buildScenarioManifestItems(comparison, links)[0],
    comment: renderScenariosComment(comparison, links),
  };
}

function buildHeadSide(headResult, commit) {
  if (headResult === HEAD_RESULTS.unplayed)
    return { ...buildSide('head', commit, null), hasPlayed: false };
  const status =
    headResult === HEAD_RESULTS.passes
      ? VERDICT_STATUSES.passed
      : VERDICT_STATUSES.failed;
  return buildSide('head', commit, status);
}

function buildSide(label, commit, status) {
  return {
    scenario: SCENARIO,
    label,
    commit,
    exitCode: status === VERDICT_STATUSES.passed ? 0 : 1,
    seconds: SECONDS_PLAYED,
    hasPlayed: true,
    verdicts: status
      ? [
          {
            description: 'a problem names co2_generator within 12 min',
            status,
            minute: status === VERDICT_STATUSES.passed ? 9.6 : null,
            detail: '',
          },
        ]
      : [],
    runtimeMinutesByRelay: {},
    zones: {},
  };
}

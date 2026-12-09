import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readEvidenceFromComments } from './evidence-comments.mjs';
import { buildStoryboard } from './storyboard.mjs';
import { buildInputs } from './storyboard-fixtures.mjs';
import {
  HEAD_RESULTS,
  SAFETY_ITEM_ID,
  SCENARIO_ITEM_ID,
  SCENARIOS_DATA_URL,
  buildPlanProvenByScenario,
  buildScenarioCapture,
} from './scenario-proof-fixtures.mjs';

describe('a Scenarios comment read back without a manifest (#275)', () => {
  const capture = buildScenarioCapture({ headResult: HEAD_RESULTS.passes });
  const evidence = readEvidenceFromComments([{ body: capture.comment }]);

  it('gives one scenario-comparison item per planned id, at head, with its scenarios.json', () => {
    assert.deepEqual(evidence, [
      {
        id: SCENARIO_ITEM_ID,
        kind: 'scenario-comparison',
        commit: 'abc1234',
        commentMarker: '<!-- showcase-scenarios -->',
        files: { data: SCENARIOS_DATA_URL },
        summary: '',
      },
    ]);
  });

  it('proves the safety item its scenario names', () => {
    const inputs = buildInputs({ plan: buildPlanProvenByScenario() });
    const storyboard = buildStoryboard({
      ...inputs,
      evidence,
      evidenceData: {
        ...inputs.evidenceData,
        [SCENARIOS_DATA_URL]: capture.comparison,
      },
    });
    const safety = storyboard.scenes.find(
      (scene) => scene.id === SAFETY_ITEM_ID,
    );
    assert.equal(safety.content.isProven, true);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RED_GREEN_MARKER,
  VERDICTS,
  buildProofItem,
  buildRedGreenManifestItems,
  isProofComplete,
  judgeSpec,
  renderRedGreenComment,
  shortenFailure,
  summarizeVitestReport,
} from './red-green-proof.mjs';

const CHECKOUT_ROOT = '/work/tempestas';
const SPEC = 'apps/server/src/app/rules/rules-config.spec.ts';
const BASE_COMMIT = 'eed3050aaaaaaa';
const HEAD_COMMIT = '50f4808bbbbbbb';

const GREEN_RUN = {
  loadError: null,
  tests: [
    { name: 'accepts the pumphouse', status: 'passed', failure: null },
    { name: 'refuses toString as a kind', status: 'passed', failure: null },
  ],
};
const RED_RUN = {
  loadError: null,
  tests: [
    { name: 'accepts the pumphouse', status: 'passed', failure: null },
    {
      name: 'refuses toString as a kind',
      status: 'failed',
      failure: 'TypeError: ruleKind.keys is not iterable',
    },
  ],
};
const UNLOADABLE_RUN = {
  loadError:
    'SyntaxError: The requested module does not provide an export named pickGaugeColor',
  tests: [],
};
const EMPTY_RUN = { loadError: null, tests: [] };

function buildProof(baseRun, headRun) {
  return {
    base: BASE_COMMIT,
    head: HEAD_COMMIT,
    capturedAt: '2026-12-02T06:00:00.000Z',
    items: [
      buildProofItem(
        {
          id: 'kind-check',
          proves: 'An inherited key is not a rule kind.',
          specs: [SPEC],
        },
        { [SPEC]: baseRun },
        { [SPEC]: headRun },
      ),
    ],
  };
}

describe('reading a Vitest JSON report', () => {
  it('keys each spec by its path in the checkout and keeps a short failure', () => {
    const report = {
      testResults: [
        {
          name: `${CHECKOUT_ROOT}/${SPEC}`,
          status: 'failed',
          message: '',
          assertionResults: [
            {
              fullName: 'accepts the pumphouse',
              status: 'passed',
              failureMessages: [],
            },
            {
              fullName: 'refuses toString as a kind',
              status: 'failed',
              failureMessages: [
                '\u001b[31mTypeError: ruleKind.keys is not iterable\u001b[39m\n    at parse (rules-config.ts:40:3)',
              ],
            },
          ],
        },
      ],
    };
    assert.deepEqual(summarizeVitestReport(report, CHECKOUT_ROOT), {
      [SPEC]: RED_RUN,
    });
  });

  it('says a spec that failed with no tests did not load', () => {
    const report = {
      testResults: [
        {
          name: `${CHECKOUT_ROOT}/${SPEC}`,
          status: 'failed',
          message:
            'SyntaxError: The requested module does not provide an export named pickGaugeColor',
          assertionResults: [],
        },
      ],
    };
    assert.deepEqual(
      summarizeVitestReport(report, CHECKOUT_ROOT)[SPEC],
      UNLOADABLE_RUN,
    );
  });
});

describe('shortening a failure message', () => {
  it('keeps the first line without colour codes', () => {
    assert.equal(
      shortenFailure(
        '\n\u001b[31mAssertionError: expected 1 to be 2\u001b[39m\n  at x.spec.ts:3',
      ),
      'AssertionError: expected 1 to be 2',
    );
  });

  it('cuts a very long line', () => {
    const shortened = shortenFailure('x'.repeat(500));
    assert.equal(shortened.length, 200);
    assert.ok(shortened.endsWith('…'));
  });
});

describe('judging a spec', () => {
  it('is proven when it fails at the base and passes at head', () => {
    assert.equal(judgeSpec(RED_RUN, GREEN_RUN), VERDICTS.proven);
  });

  it('is proven, but marked, when it does not even load at the base', () => {
    assert.equal(
      judgeSpec(UNLOADABLE_RUN, GREEN_RUN),
      VERDICTS.provenByLoadFailure,
    );
  });

  it('proves nothing when it already passes at the base', () => {
    assert.equal(judgeSpec(GREEN_RUN, GREEN_RUN), VERDICTS.passesAtBase);
  });

  it('is an error when it fails at head', () => {
    assert.equal(judgeSpec(RED_RUN, RED_RUN), VERDICTS.failsAtHead);
  });

  it('is an error when no test ran at head', () => {
    assert.equal(judgeSpec(RED_RUN, EMPTY_RUN), VERDICTS.failsAtHead);
  });

  it('proves nothing when Vitest never reported the spec at the base', () => {
    const item = buildProofItem(
      { id: 'kind-check', proves: '', specs: [SPEC] },
      {},
      { [SPEC]: GREEN_RUN },
    );
    assert.equal(item.specs[0].verdict, VERDICTS.notRunAtBase);
    assert.equal(item.specs[0].base, null);
  });

  it('proves nothing when the base report has no results at all', () => {
    const baseRuns = summarizeVitestReport({ testResults: [] }, CHECKOUT_ROOT);
    const item = buildProofItem(
      { id: 'kind-check', proves: '', specs: [SPEC] },
      baseRuns,
      { [SPEC]: GREEN_RUN },
    );
    assert.equal(item.specs[0].verdict, VERDICTS.notRunAtBase);
  });

  it('is an error when Vitest never reported the spec at head', () => {
    assert.equal(judgeSpec(RED_RUN, null), VERDICTS.failsAtHead);
  });
});

describe('a whole proof', () => {
  it('is complete only when every spec is proven', () => {
    assert.equal(isProofComplete(buildProof(RED_RUN, GREEN_RUN)), true);
    assert.equal(isProofComplete(buildProof(UNLOADABLE_RUN, GREEN_RUN)), true);
    assert.equal(isProofComplete(buildProof(GREEN_RUN, GREEN_RUN)), false);
    assert.equal(isProofComplete(buildProof(null, GREEN_RUN)), false);
  });
});

describe('rendering the red-green comment', () => {
  it('shows red at the base, green at head, and the failing test', () => {
    const comment = renderRedGreenComment(buildProof(RED_RUN, GREEN_RUN), {
      dataUrl: 'https://media.example/red-green.json',
    });
    assert.ok(comment.startsWith(RED_GREEN_MARKER));
    assert.match(comment, /Proven: red at the base, green at head/);
    assert.match(
      comment,
      /\| Result \| 1 of 2 tests fail \| 2 of 2 tests pass \|/,
    );
    assert.match(
      comment,
      /- \*\*refuses toString as a kind\*\*: `TypeError: ruleKind\.keys is not iterable`/,
    );
    assert.match(comment, /Base, `eed3050`/);
    assert.match(comment, /\[red-green\.json\]/);
  });

  it('says a spec that does not load at the base', () => {
    const comment = renderRedGreenComment(
      buildProof(UNLOADABLE_RUN, GREEN_RUN),
    );
    assert.match(comment, /\| Result \| does not load \| 2 of 2 tests pass \|/);
    assert.match(comment, /At the base, the spec does not load: `SyntaxError/);
    assert.match(comment, /Red only because it does not load at the base/);
    assert.doesNotMatch(comment, /Proven: red at the base/);
  });

  it('says a spec Vitest never ran at the base proves nothing', () => {
    const comment = renderRedGreenComment(buildProof(null, GREEN_RUN));
    assert.match(
      comment,
      /Proves nothing: Vitest ran no such spec at the base/,
    );
    assert.match(comment, /\| Result \| not run \| 2 of 2 tests pass \|/);
  });

  it('says a spec that passes at the base proves nothing', () => {
    const comment = renderRedGreenComment(buildProof(GREEN_RUN, GREEN_RUN));
    assert.match(comment, /Proves nothing: it already passes at the base/);
  });
});

describe('the manifest items for a red-green proof', () => {
  it('records each item at the head commit with a summary', () => {
    assert.deepEqual(
      buildRedGreenManifestItems(
        buildProof(RED_RUN, GREEN_RUN),
        'https://media.example/red-green.json',
      ),
      [
        {
          id: 'kind-check',
          kind: 'red-green',
          commit: HEAD_COMMIT,
          capturedAt: '2026-12-02T06:00:00.000Z',
          commentMarker: RED_GREEN_MARKER,
          files: { data: 'https://media.example/red-green.json' },
          summary: `${SPEC}: 1 of 2 tests fail at the base, 2 of 2 tests pass at head`,
        },
      ],
    );
  });
});

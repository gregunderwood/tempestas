import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeReviewState,
  listHardeningFindings,
  parseFindings,
} from './review-rounds.mjs';
import {
  countWords,
  makeHeadline,
  readBullets,
  readSection,
  toPlainText,
} from './markdown-text.mjs';

const ROUND_ONE = `## Review round 1

Reviewed at \`3820697\`.

Checked and fine:
- **Cleanup.** Both tools trap \`EXIT\`.

### Findings

1. **blocking**: \`tools/showcase/red-green-proof.mjs:81-95\` (\`buildProofItem\`), asserted by \`red-green-proof.test.mjs:151\`. A spec that Vitest never reported at the base counts as red. This is a real path. **Fix:** give "not run" its own verdict.

2. **important**: \`tools/showcase/api-capture.sh\` and \`tools/showcase/red-green.sh\` repeat code instead of sharing it.
   - \`parse_arguments\` is near-identical.

   **Fix:** move it into a shared lib.

3. **nit**: \`docs/Showcase.md:17\` says too much.

Count: 1 blocking, 1 important, 1 nit.`;

const ROUND_ONE_ADDRESSED = `## Round 1 addressed

All findings are fixed in \`a87b06c\`.

1. **Blocking, fixed.** A spec missing from Vitest's report now gets the verdict \`not-run-at-base\`. The old test is flipped.
2. **Important, declined.**
   - The two scripts differ enough to keep apart. More detail.
3. **Nit, fixed.** Done.`;

const ROUND_TWO_NITS_ONLY = `## Review round 2

### Findings

1. **nit**: \`tools/showcase/api-examples.mjs:33\` splits acronyms badly.

Count: 0 blocking, 0 important, 1 nit.`;

function asComments(...bodies) {
  return bodies.map((body, index) => ({ id: index + 1, body }));
}

describe('reading review rounds', () => {
  it('reads each numbered finding with its rating, and stops at the count', () => {
    const findings = parseFindings(ROUND_ONE);
    assert.deepEqual(
      findings.map((finding) => [finding.number, finding.rating]),
      [
        [1, 'blocking'],
        [2, 'important'],
        [3, 'nit'],
      ],
    );
    assert.ok(!findings[2].text.includes('Count:'));
  });

  it('has not ended while the last round has a blocking or important finding', () => {
    const state = describeReviewState(asComments(ROUND_ONE));
    assert.equal(state.hasEnded, false);
    assert.match(state.reason, /round 1 has 2 blocking or important/);
  });

  it('has not ended before any round', () => {
    assert.equal(describeReviewState(asComments('LGTM')).hasEnded, false);
  });

  it('ends with a round of nits only', () => {
    const state = describeReviewState(
      asComments(ROUND_ONE, ROUND_TWO_NITS_ONLY),
    );
    assert.equal(state.hasEnded, true);
    assert.match(state.reason, /round 2 found nothing blocking or important/);
  });

  it('ends with a Nits addressed comment', () => {
    const state = describeReviewState(
      asComments(ROUND_ONE, '## Nits addressed\n\n1. Fixed.'),
    );
    assert.equal(state.hasEnded, true);
  });
});

describe('the findings that hardened the change', () => {
  const findings = listHardeningFindings(
    asComments(ROUND_ONE, ROUND_ONE_ADDRESSED, ROUND_TWO_NITS_ONLY),
  );

  it('keeps only blocking and important findings', () => {
    assert.deepEqual(
      findings.map((finding) => finding.rating),
      ['blocking', 'important'],
    );
  });

  it('says what was wrong, not only where', () => {
    assert.equal(
      findings[0].location,
      'tools/showcase/red-green-proof.mjs:81-95',
    );
    assert.equal(
      findings[0].problem,
      'A spec that Vitest never reported at the base counts as red.',
    );
    assert.equal(
      findings[1].problem,
      'tools/showcase/api-capture.sh and tools/showcase/red-green.sh repeat code instead of sharing it.',
    );
  });

  it('pairs each finding with its answer by number', () => {
    assert.equal(findings[0].outcome, 'fixed');
    assert.equal(
      findings[0].fix,
      "A spec missing from Vitest's report now gets the verdict not-run-at-base.",
    );
    assert.equal(findings[1].outcome, 'declined');
    assert.equal(
      findings[1].fix,
      'The two scripts differ enough to keep apart.',
    );
  });

  it('marks a finding with no answer on the PR as unanswered', () => {
    const [unanswered] = listHardeningFindings(asComments(ROUND_ONE));
    assert.equal(unanswered.outcome, 'unanswered');
    assert.equal(unanswered.fix, null);
  });
});

describe('markdown text', () => {
  const body = `Closes #260.\n\n## Verified locally\n\n- **Gate:** passes.\n  Second line.\n- **Bench.** ran\n\n## After merge\n\n- Deploy.`;

  it('reads a section up to the next heading', () => {
    assert.equal(
      readSection(body, 'Verified locally'),
      '- **Gate:** passes.\n  Second line.\n- **Bench.** ran',
    );
    assert.equal(readSection(body, 'Missing'), '');
  });

  it('joins a bullet’s continuation lines', () => {
    assert.deepEqual(readBullets(readSection(body, 'Verified locally')), [
      '**Gate:** passes.\nSecond line.',
      '**Bench.** ran',
    ]);
  });

  it('turns markdown into plain text', () => {
    assert.equal(
      toPlainText('**Bold** `code` [link](https://x.y) <img src="z">'),
      'Bold code link',
    );
  });

  it('makes a headline from the first clause that stands alone', () => {
    assert.equal(
      makeHeadline(
        'Two capture tools read the showcase plan: api-capture runs its requests on the merge-base and at head.',
        12,
      ),
      'Two capture tools read the showcase plan',
    );
    assert.equal(makeHeadline('Short and sweet.', 12), 'Short and sweet');
  });

  it('cuts a headline with no clause break at the word limit', () => {
    const headline = makeHeadline(
      'one two three four five six seven eight nine ten eleven twelve thirteen fourteen',
      12,
    );
    assert.equal(countWords(headline), 12);
    assert.ok(headline.endsWith('…'));
  });
});

describe('plain text from code', () => {
  it('keeps a glob in a code span as it is', () => {
    assert.equal(
      toPlainText('adds `test/**/*.spec.ts` to **the** include'),
      'adds test/**/*.spec.ts to the include',
    );
  });
});

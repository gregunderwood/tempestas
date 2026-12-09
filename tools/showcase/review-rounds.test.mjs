import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ANSWER_LABELS,
  OUTCOMES,
  describeReviewState,
  listHardeningFindings,
  parseAnswers,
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

  it('waits for Nits addressed after a round of nits only', () => {
    const waiting = describeReviewState(
      asComments(ROUND_ONE, ROUND_TWO_NITS_ONLY),
    );
    assert.equal(waiting.hasEnded, false);
    assert.match(waiting.reason, /"Nits addressed" is not posted yet/);
    const ended = describeReviewState(
      asComments(
        ROUND_ONE,
        ROUND_TWO_NITS_ONLY,
        '## Nits addressed\n\n1. Fixed.',
      ),
    );
    assert.equal(ended.hasEnded, true);
    assert.equal(ended.isCapped, false);
  });

  it('ends at once after a round with no findings', () => {
    const state = describeReviewState(
      asComments(ROUND_ONE, '## Review round 2\n\nNo findings.'),
    );
    assert.equal(state.hasEnded, true);
  });

  it('never ends with a Nits addressed after blocking findings', () => {
    const state = describeReviewState(
      asComments(ROUND_ONE, '## Nits addressed\n\n1. Fixed.'),
    );
    assert.equal(state.hasEnded, false);
  });

  it('refuses a round whose ratings it cannot read', () => {
    const state = describeReviewState(
      asComments(
        '## Review round 1\n\nSome prose.\n\n  - **blocking** nested where no item starts.\n',
      ),
    );
    assert.equal(state.hasEnded, false);
    assert.match(state.reason, /cannot read review round 1's findings/);
  });

  it('refuses a round that rates something blocking it could not read', () => {
    const roundsRatedOutsideItems = {
      'a bold label paragraph':
        '**Blocking:** `foo.ts:12` energises the relay on boot.',
      'a Blocking heading over a paragraph':
        '### Blocking\n\n**`foo.ts:12`.** The relay energises on boot.',
      'a Blocking heading with no summary':
        '#### Blocking\n\nThe relay energises on boot (`foo.ts:12`).',
      'a bold paragraph after a list of nits':
        '1. **nit**: naming.\n\n**Blocking.** `foo.ts:12` energises the relay on boot.',
    };
    for (const [format, findings] of Object.entries(roundsRatedOutsideItems)) {
      const state = describeReviewState(
        asComments(
          `## Review round 1\n\n${findings}\n`,
          '## Round 1 addressed\n\n1. **Blocking, fixed.** ok',
        ),
      );
      assert.equal(state.hasEnded, false, format);
      assert.match(
        state.reason,
        /cannot read review round 1's findings: it rates something blocking or important/,
        format,
      );
    }
  });

  it('refuses a round whose count disagrees with what it read', () => {
    const state = describeReviewState(
      asComments(ROUND_TWO_NITS_ONLY.replace('0 blocking', '1 blocking')),
    );
    assert.match(state.reason, /its count says 1 blocking or important/);
  });

  it('reads answers that open without a heading', () => {
    const roundFour = ROUND_ONE.replace('Review round 1', 'Review round 4');
    for (const opening of [
      'Round 4 addressed in 59d5674.',
      'Answering review round 4, in c99fa5e.',
    ]) {
      const findings = listHardeningFindings(
        asComments(
          roundFour,
          `${opening}\n\n1. **Blocking, fixed.** Done.\n2. **Important, fixed.** Done too.`,
        ),
      );
      assert.deepEqual(
        findings.map((finding) => finding.outcome),
        ['fixed', 'fixed'],
      );
    }
  });

  it('reads answers in a table', () => {
    const [finding] = listHardeningFindings(
      asComments(
        ROUND_ONE,
        '## Round 1 addressed\n\n| # | Rating | Outcome |\n| - | - | - |\n| 1 | blocking | **Fixed.** It has its own verdict. |\n| 2 | important | **Declined.** Kept apart. |',
      ),
    );
    assert.equal(finding.outcome, 'fixed');
    assert.equal(finding.fix, 'It has its own verdict.');
  });

  it('ends at the round-3 cap only when every blocking and important finding is fixed', () => {
    const roundThree = ROUND_ONE.replace('Review round 1', 'Review round 3');
    const allFixed = describeReviewState(
      asComments(
        roundThree,
        '## Round 3 addressed\n\n1. **Blocking, fixed.** A.\n2. **Important, fixed.** B.',
      ),
    );
    assert.equal(allFixed.hasEnded, true);
    assert.equal(allFixed.isCapped, true);
    const oneDeclined = describeReviewState(
      asComments(
        roundThree,
        '## Round 3 addressed\n\n1. **Blocking, fixed.** A.\n2. **Important, declined.** B.',
      ),
    );
    assert.equal(oneDeclined.hasEnded, false);
    const oneUnanswered = describeReviewState(
      asComments(
        roundThree,
        '## Round 3 addressed\n\n1. **Blocking, fixed.** A.',
      ),
    );
    assert.equal(oneUnanswered.hasEnded, false);
  });

  it('opens again when a round with blocking findings follows a Nits addressed', () => {
    const state = describeReviewState(
      asComments(
        ROUND_TWO_NITS_ONLY,
        '## Nits addressed\n\n1. Fixed.',
        ROUND_ONE.replace('Review round 1', 'Review round 3'),
      ),
    );
    assert.equal(state.hasEnded, false);
    assert.match(state.reason, /round 3 has 2 blocking or important/);
  });

  it('stays open when a round before the last allowed one is only answered', () => {
    const state = describeReviewState(
      asComments(ROUND_ONE, ROUND_ONE_ADDRESSED),
    );
    assert.equal(state.hasEnded, false);
  });
});

function readRealComments(pullRequest, count) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    body: readFileSync(
      new URL(
        `./review-fixtures/pr-${pullRequest}-${index + 1}.md`,
        import.meta.url,
      ),
      'utf8',
    ),
  }));
}

describe('real review comments, rated under headings (#252)', () => {
  const comments = readRealComments(252, 6);
  const findings = listHardeningFindings(comments);

  it('takes each rating from the heading above the item', () => {
    assert.deepEqual(
      parseFindings(comments[4].body).map((finding) => [
        finding.number,
        finding.rating,
      ]),
      [
        [1, 'important'],
        [2, 'nit'],
        [3, 'nit'],
        [4, 'nit'],
        [5, 'nit'],
        [6, 'nit'],
        [7, 'nit'],
        [8, 'nit'],
      ],
    );
  });

  it('finds the ten important findings across three rounds, each fixed', () => {
    assert.deepEqual(
      findings.map((finding) => `${finding.round}.${finding.number}`),
      ['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '2.1', '2.2', '3.1'],
    );
    assert.ok(findings.every((finding) => finding.outcome === 'fixed'));
  });

  it('uses the bold summary as the problem, and the answer after Fixed as the fix', () => {
    assert.equal(
      findings[1].problem,
      'A released line is described as if releasing made it safe.',
    );
    assert.equal(
      findings[1].fix,
      "A released line now says it keeps its last level until the board restarts, then takes the pin's power-on level, with nothing left to switch it.",
    );
  });

  it('reads a plain Left. answer to a nit as left', () => {
    const answers = parseAnswers(comments[5].body);
    assert.equal(answers.find((answer) => answer.number === 4).outcome, 'left');
    assert.equal(
      answers.find((answer) => answer.number === 2).outcome,
      'fixed',
    );
  });

  it('has not ended at round 3 until it is answered', () => {
    assert.equal(describeReviewState(comments.slice(0, 5)).hasEnded, false);
  });

  it('ends at the round-3 cap, with round 3’s important finding fixed', () => {
    const state = describeReviewState(comments);
    assert.equal(state.hasEnded, true);
    assert.equal(state.isCapped, true);
    assert.match(state.reason, /round-3 cap/);
  });
});

describe('real review comments, rated inline (#268)', () => {
  const comments = readRealComments(268, 4);
  const findings = listHardeningFindings(comments);

  it('finds the blocking and important findings of round 1, each fixed', () => {
    assert.deepEqual(
      findings.map((finding) => [
        finding.number,
        finding.rating,
        finding.outcome,
      ]),
      [
        [1, 'blocking', 'fixed'],
        [2, 'important', 'fixed'],
        [3, 'important', 'fixed'],
      ],
    );
  });

  it('ends once the nits-only round 2 has its Nits addressed', () => {
    assert.equal(describeReviewState(comments.slice(0, 3)).hasEnded, false);
    assert.equal(describeReviewState(comments).hasEnded, true);
  });
});

describe('real review comments, as bullets (#156)', () => {
  const comments = readRealComments(156, 6);
  const findings = listHardeningFindings(comments);

  it('reads each bulleted finding and its bulleted answer', () => {
    assert.deepEqual(
      findings.map((finding) => [
        finding.round,
        finding.rating,
        finding.outcome,
      ]),
      [
        [1, 'blocking', 'fixed'],
        [1, 'important', 'fixed'],
        [2, 'important', 'fixed'],
      ],
    );
    assert.equal(
      findings[1].problem,
      'The device-is-off check races a switch.',
    );
  });

  it('does not end on round 1 alone, which has a blocking finding', () => {
    assert.equal(describeReviewState(comments.slice(0, 1)).hasEnded, false);
  });

  it('ends once round 3’s nits are addressed', () => {
    assert.equal(describeReviewState(comments).hasEnded, true);
  });
});

describe('real review comments, answered without a heading (#237)', () => {
  const comments = readRealComments(237, 10);
  const findings = listHardeningFindings(comments);

  it('finds the sixteen blocking and important findings, each answered', () => {
    assert.equal(findings.length, 16);
    assert.ok(findings.every((finding) => finding.outcome === 'fixed'));
  });

  it('reads the fix after "fixed in" and its code span', () => {
    assert.match(findings[0].fix, /^the sample interval must be finite/);
  });

  it('ends at round 5, which found only nits, once they are addressed', () => {
    assert.equal(describeReviewState(comments.slice(0, 9)).hasEnded, false);
    assert.equal(describeReviewState(comments).hasEnded, true);
  });
});

describe('real review comments, answered with a rating in the explanation (#296)', () => {
  const comments = readRealComments(296, 6);
  const findings = listHardeningFindings(comments);

  it('pairs round 1’s blocking finding with its own Fixed answer', () => {
    const [blockingFinding] = findings;
    assert.deepEqual(
      [blockingFinding.round, blockingFinding.number, blockingFinding.rating],
      [1, 1, 'blocking'],
    );
    assert.equal(blockingFinding.outcome, 'fixed');
    assert.match(blockingFinding.fix, /^The check now only raises a problem/);
  });

  it('keeps the nit’s Left answer on finding 6, unrated', () => {
    const leftAnswer = parseAnswers(comments[1].body).find(
      (answer) => answer.number === 6,
    );
    assert.equal(leftAnswer.outcome, 'left');
    assert.equal(leftAnswer.rating, null);
  });

  it('finds every blocking and important finding of the three rounds fixed', () => {
    assert.deepEqual(
      findings.map((finding) => [
        `${finding.round}.${finding.number}`,
        finding.outcome,
      ]),
      [
        ['1.1', 'fixed'],
        ['1.2', 'fixed'],
        ['1.3', 'fixed'],
        ['1.4', 'fixed'],
        ['1.5', 'fixed'],
        ['2.1', 'fixed'],
        ['3.1', 'fixed'],
      ],
    );
  });
});

describe('real review comments, with a fix that opens with a link (#269)', () => {
  const comments = readRealComments(269, 2);
  const findings = listHardeningFindings(comments);

  it('shows the sentence after the link as the fix, not the link', () => {
    const doneWhenFinding = findings.find(
      (finding) => finding.rating === 'important' && finding.number === 2,
    );
    assert.equal(doneWhenFinding.outcome, 'fixed');
    assert.equal(
      doneWhenFinding.fix,
      "A linked comment says waits under 3 s play at real speed, node-configuration's 1.9 s wait on sim-pi plays at real speed on screen, and node-update's 8 s waits are the time-lapse proof.",
    );
  });

  it('keeps every other fix as it was written', () => {
    assert.ok(findings.every((finding) => !finding.fix.includes('https://')));
    assert.match(findings[0].fix, /^waitFor now scrolls its target into view/);
  });
});

describe('a fix that opens with a bare link', () => {
  function readFix(answer) {
    const [finding] = listHardeningFindings(
      asComments(
        '## Review round 1\n\n1. **important**: the relay starts on.\n\nCount: 0 blocking, 1 important.',
        `## Round 1 addressed\n\n1. **Fixed.** ${answer}`,
      ),
    );
    return finding.fix;
  }

  it('reads as the sentence after the link', () => {
    assert.equal(
      readFix(
        'https://github.com/owner/repo/pull/12 The relay now starts off. More.',
      ),
      'The relay now starts off.',
    );
  });

  it('reads as the sentence after a colon that follows the link', () => {
    assert.equal(
      readFix('https://example.com/notes: the relay now starts off.'),
      'The relay now starts off.',
    );
  });

  it('names the link by what it points at when nothing follows it', () => {
    assert.equal(
      readFix(
        'https://github.com/owner/repo/issues/258#issuecomment-7338354698',
      ),
      'A linked comment.',
    );
    assert.equal(
      readFix('https://github.com/owner/repo/commit/a9855f2'),
      'A linked commit.',
    );
    assert.equal(readFix('https://example.com/notes'), 'A linked page.');
  });

  it('reads an autolinked <link> as words too', () => {
    assert.equal(
      readFix(
        '<https://github.com/owner/repo/issues/3#issuecomment-1> says so.',
      ),
      'A linked comment says so.',
    );
    assert.equal(
      readFix('<https://github.com/owner/repo/commit/a9855f2>'),
      'A linked commit.',
    );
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

describe('the outcome of each answer the review-round skill offers', () => {
  const answers = parseAnswers(`## Round 1 addressed

1. **Blocking, fixed.** The check now runs first.
2. **Important, partly fixed.** The retry count now shows; the timer does not.
3. **Important, declined.** The two scripts differ enough to keep apart.
4. **Important, left.** The old name stays until the next release.
5. Kept. The longer name says more.`);

  it('reads Left and Kept as left, apart from Declined', () => {
    assert.deepEqual(
      answers.map((answer) => answer.outcome),
      ['fixed', 'partly fixed', 'declined', 'left', 'left'],
    );
  });

  it('keeps the words after a Kept. lead as the reason', () => {
    assert.equal(answers[4].text, 'The longer name says more.');
  });

  it('keeps a reason that opens with Kept after a bold lead, whole', () => {
    const [declined, rated] = parseAnswers(`## Round 1 addressed

1. **Declined.** Kept the two scripts apart, since they differ. More here.
2. **Important, declined.** Kept the two scripts apart.`);
    assert.equal(
      declined.text,
      'Kept the two scripts apart, since they differ. More here.',
    );
    assert.equal(rated.text, 'Kept the two scripts apart.');
  });

  it('keeps a sentence that only opens with an outcome word, whole', () => {
    const answers = parseAnswers(`## Round 1 addressed

1. Left the old name in place, since it says more.
2. Fixed the relay so it starts off.
3. Declined the shared helper, since the two scripts differ.`);
    assert.deepEqual(
      answers.map((answer) => [answer.outcome, answer.text]),
      [
        ['left', 'Left the old name in place, since it says more.'],
        ['fixed', 'Fixed the relay so it starts off.'],
        [
          'declined',
          'Declined the shared helper, since the two scripts differ.',
        ],
      ],
    );
  });

  it('takes a bare outcome word off only as a lead of its own', () => {
    const answers = parseAnswers(`## Round 1 addressed

1. Fixed: the relay now starts off.
2. Left. The old name says more.
3. Declined: the two scripts differ.
4. Done. The note is on the issue.
5. Added: a spec for the empty case.`);
    assert.deepEqual(
      answers.map((answer) => [answer.outcome, answer.text]),
      [
        ['fixed', 'the relay now starts off.'],
        ['left', 'The old name says more.'],
        ['declined', 'the two scripts differ.'],
        ['fixed', 'The note is on the issue.'],
        ['fixed', 'a spec for the empty case.'],
      ],
    );
  });

  it('takes a "Fixed in <ref>" lead off when more follows it', () => {
    const answers = parseAnswers(`## Round 1 addressed

1. Fixed in a9855f2. The relay now starts off.
2. Fixed in a9855f2: the relay now starts off.
3. Fixed in \`mqtt-contract.ts\` and MQTT Contract.md: the revision is null.
4. Fixed in the PR body.
5. Left in place, since the old name says more.`);
    assert.deepEqual(
      answers.map((answer) => [answer.outcome, answer.text]),
      [
        ['fixed', 'The relay now starts off.'],
        ['fixed', 'the relay now starts off.'],
        ['fixed', 'the revision is null.'],
        ['fixed', 'Fixed in the PR body.'],
        ['left', 'Left in place, since the old name says more.'],
      ],
    );
  });

  it('keeps a "Fixed in <file> by <how>." sentence whole, since its place is no reference', () => {
    const answers = parseAnswers(`## Round 1 addressed

1. Fixed in review-rounds.mjs by reading the lead only. Specs cover both shapes.
2. Fixed in v1.2.3, released today. Nothing else.
3. Fixed in the relay module by defaulting it off. The spec covers it.
4. Fixed in e.g. the PR body. Then more.
5. Fixed in #330 and tools/showcase/plan.mjs. Both shapes read.
6. Fixed in the PR body. The gate passes.`);
    assert.deepEqual(
      answers.map((answer) => answer.text),
      [
        'Fixed in review-rounds.mjs by reading the lead only. Specs cover both shapes.',
        'Fixed in v1.2.3, released today. Nothing else.',
        'Fixed in the relay module by defaulting it off. The spec covers it.',
        'Fixed in e.g. the PR body. Then more.',
        'Both shapes read.',
        'The gate passes.',
      ],
    );
  });

  it('takes a "Fixed in <link>" lead off when more follows it', () => {
    const answers = parseAnswers(`## Round 1 addressed

1. Fixed in https://github.com/owner/repo/commit/abc1234. Relay off.
2. Fixed in <https://github.com/owner/repo/commit/abc1234>: relay off.`);
    assert.deepEqual(
      answers.map((answer) => answer.text),
      ['Relay off.', 'relay off.'],
    );
  });

  it('takes a lead off when a dash follows it', () => {
    const answers = parseAnswers(`## Round 1 addressed

1. Fixed — the relay now starts off.
2. Fixed in a9855f2 — the relay now starts off.
3. Left - the old name says more.
4. Left—the old name says more.`);
    assert.deepEqual(
      answers.map((answer) => answer.text),
      [
        'the relay now starts off.',
        'the relay now starts off.',
        'the old name says more.',
        'Left—the old name says more.',
      ],
    );
  });

  it('takes a bare partly fixed or not fixed lead off too', () => {
    const answers = parseAnswers(`## Round 1 addressed

1. Partly fixed: the relay starts off; the fan does not.
2. Partially fixed. The retry count shows.
3. Not fixed. The two scripts differ.`);
    assert.deepEqual(
      answers.map((answer) => [answer.outcome, answer.text]),
      [
        ['partly fixed', 'the relay starts off; the fan does not.'],
        ['partly fixed', 'The retry count shows.'],
        ['declined', 'The two scripts differ.'],
      ],
    );
  });

  it('keeps #237’s plain "Left for #225, where …" answer whole', () => {
    const roundFourAddressed = readRealComments(237, 8).at(-1);
    const leftAnswer = parseAnswers(roundFourAddressed.body).find(
      (answer) => answer.number === 5,
    );
    assert.equal(leftAnswer.outcome, 'left');
    assert.match(
      leftAnswer.text,
      /^Left for #225, where the server will clear a removed line's retained/,
    );
  });

  it('reads a rating only from the bold lead, so prose naming one answers by number', () => {
    const findings = listHardeningFindings(
      asComments(
        `## Review round 1

1. **important**: the relay starts on.
2. **important**: the fan starts on.

Count: 0 blocking, 2 important.`,
        `## Round 1 addressed

1. **Fixed.** The important relay is now off
2. **Fixed.** The fan now starts off.`,
      ),
    );
    assert.deepEqual(
      findings.map((finding) => [finding.number, finding.outcome, finding.fix]),
      [
        [1, 'fixed', 'The important relay is now off'],
        [2, 'fixed', 'The fan now starts off.'],
      ],
    );
  });

  it('labels every answered outcome, and leaves only unanswered without one', () => {
    const unlabelled = Object.values(OUTCOMES).filter(
      (outcome) => !ANSWER_LABELS[outcome],
    );
    assert.deepEqual(unlabelled, [OUTCOMES.unanswered]);
  });
});

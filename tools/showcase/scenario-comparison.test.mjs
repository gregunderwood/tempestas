import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OUTCOMES,
  SCENARIOS_MARKER,
  buildComparison,
  buildScenarioManifestItems,
  describeBand,
  findZoneBands,
  formatDuration,
  hasEveryScenarioPassedAtHead,
  hasEveryScenarioPlayedAtHead,
  judgeScenario,
  renderScenariosComment,
  summarizeSide,
} from './scenario-comparison.mjs';
import {
  findUnknownScenarios,
  listKnownScenarioNames,
} from './sandbox-scenarios.mjs';
import { listDistinctScenarios } from './scenarios.mjs';

const BASE_COMMIT = 'aaaaaaa1111111';
const HEAD_COMMIT = 'bbbbbbb2222222';
const PUMPHOUSE_BAND = { lowC: 4, highC: null };

function buildSnapshotRows() {
  return [
    { kind: 'header', schemaVersion: 1 },
    {
      kind: 'row',
      table: 'zones',
      row: {
        slug: 'greenhouse',
        rules_config: {
          rules: {
            co2_generator: { kind: 'co2-burner', nightOnBelowC: 3 },
            exhaust_fan: { kind: 'thermostat', mode: 'cool', onAtC: 30 },
          },
        },
      },
    },
    {
      kind: 'row',
      table: 'zones',
      row: {
        slug: 'pumphouse',
        rules_config: {
          rules: {
            heater: { kind: 'thermostat', mode: 'heat', onAtC: 2 },
            heat_tape: { kind: 'thermostat', mode: 'heat', onAtC: 4 },
          },
        },
      },
    },
    { kind: 'row', table: 'nodes', row: { slug: 'shed-pi' } },
  ];
}

function buildObservation(minute, pumphouseC, isHeaterRunning) {
  return {
    minute,
    temps_c: { greenhouse: 10, pumphouse: pumphouseC },
    running: {
      'pumphouse/heater': isHeaterRunning,
      'greenhouse/co2_generator': false,
      'greenhouse/none': true,
    },
  };
}

function buildRunRecord({ heaterStatus = 'passed' } = {}) {
  return {
    scenario: 'broker-restart',
    verdicts: [
      {
        description: 'the pumphouse heater runs below 2 C',
        status: heaterStatus,
        minute: 0,
        detail:
          heaterStatus === 'passed' ? 'running after 0.0 min' : 'never ran',
      },
      {
        description: 'no relay changes across the restart',
        status: 'passed',
        minute: 5.1,
        detail: '6 relays held',
      },
    ],
    events: [],
    observations: [
      buildObservation(0, 3, true),
      buildObservation(0.5, 3.5, true),
      buildObservation(1, 4.5, true),
      buildObservation(4, 5, false),
    ],
  };
}

function buildSide(label, overrides = {}) {
  return summarizeSide({
    scenario: 'broker-restart',
    label,
    commit: label === 'base' ? BASE_COMMIT : HEAD_COMMIT,
    exitCode: 0,
    seconds: 382,
    runRecord: buildRunRecord(),
    zoneBands: findZoneBands(buildSnapshotRows()),
    ...overrides,
  });
}

function buildItems() {
  return [
    {
      id: 'scenario-comparison-comment',
      proves: 'broker-restart passes on both sides.',
      scenarios: ['broker-restart'],
    },
  ];
}

function compare(baseSide, headSide) {
  return buildComparison({
    items: buildItems(),
    sidesByScenario: { 'broker-restart': { base: baseSide, head: headSide } },
    baseCommit: BASE_COMMIT,
    headCommit: HEAD_COMMIT,
    capturedAt: '2026-12-02T22:00:00.000Z',
  });
}

describe('findZoneBands', () => {
  it('reads the highest heat on-setpoint and the lowest cool one, as the Reports page does', () => {
    assert.deepEqual(findZoneBands(buildSnapshotRows()), {
      greenhouse: { lowC: null, highC: 30 },
      pumphouse: { lowC: 4, highC: null },
    });
  });

  it('gives a zone with no thermostat rules no band', () => {
    const rows = [
      { kind: 'row', table: 'zones', row: { slug: 'shed', rules_config: {} } },
    ];
    assert.deepEqual(findZoneBands(rows), {
      shed: { lowC: null, highC: null },
    });
  });
});

describe('summarizeSide', () => {
  it("adds up each relay's runtime, holding each look until the next for at most a minute, and skips outputs with no role", () => {
    const side = buildSide('head');
    assert.deepEqual(side.runtimeMinutesByRelay, {
      'pumphouse/heater': 2,
      'greenhouse/co2_generator': 0,
    });
  });

  it('counts time in range per zone against its band, and its lowest temperature', () => {
    const side = buildSide('head');
    assert.deepEqual(side.zones.pumphouse, {
      band: PUMPHOUSE_BAND,
      minutesInRange: 1,
      minutesObserved: 2,
      lowestC: 3,
    });
    assert.equal(side.zones.greenhouse.minutesInRange, 2);
  });

  it('keeps each verdict, and marks a side that left no run.json as not played', () => {
    assert.equal(buildSide('head').verdicts.length, 2);
    const unplayed = buildSide('base', { runRecord: null, exitCode: 2 });
    assert.equal(unplayed.hasPlayed, false);
    assert.deepEqual(unplayed.verdicts, []);
  });
});

describe('judgeScenario', () => {
  const failingRun = buildRunRecord({ heaterStatus: 'failed' });

  it('passes on both sides when every expectation passes on each', () => {
    assert.equal(
      judgeScenario({ base: buildSide('base'), head: buildSide('head') }),
      OUTCOMES.passesOnBothSides,
    );
  });

  it('fails at head when an expectation fails there, whatever the base did', () => {
    const head = buildSide('head', { runRecord: failingRun, exitCode: 1 });
    assert.equal(
      judgeScenario({ base: buildSide('base'), head }),
      OUTCOMES.failsAtHead,
    );
  });

  it('passes only at head when the base fails, as a fix does', () => {
    const base = buildSide('base', { runRecord: failingRun, exitCode: 1 });
    assert.equal(
      judgeScenario({ base, head: buildSide('head') }),
      OUTCOMES.passesOnlyAtHead,
    );
  });

  it('says when either side could not play', () => {
    const unplayed = (label) =>
      buildSide(label, { runRecord: null, exitCode: 2 });
    assert.equal(
      judgeScenario({ base: buildSide('base'), head: unplayed('head') }),
      OUTCOMES.unplayedAtHead,
    );
    assert.equal(
      judgeScenario({ base: unplayed('base'), head: buildSide('head') }),
      OUTCOMES.passesAtHeadUnplayedAtBase,
    );
  });
});

describe('the comparison', () => {
  it('passes only when every scenario played and passed at head', () => {
    const passing = compare(buildSide('base'), buildSide('head'));
    assert.equal(hasEveryScenarioPassedAtHead(passing), true);
    const failing = compare(
      buildSide('base'),
      buildSide('head', {
        runRecord: buildRunRecord({ heaterStatus: 'failed' }),
      }),
    );
    assert.equal(hasEveryScenarioPassedAtHead(failing), false);
    assert.equal(hasEveryScenarioPlayedAtHead(failing), true);
    const unplayed = compare(
      buildSide('base'),
      buildSide('head', { runRecord: null }),
    );
    assert.equal(hasEveryScenarioPlayedAtHead(unplayed), false);
  });
});

describe('renderScenariosComment', () => {
  const mediaUrl = 'https://media.example/pr/206/bbbbbbb-run';

  it('starts with the marker, and shows each expectation, the time each side took, runtime and time in range', () => {
    const comment = renderScenariosComment(
      compare(buildSide('base'), buildSide('head')),
      {
        dataUrl: `${mediaUrl}/scenarios.json`,
        mediaUrl,
      },
    );
    assert.ok(comment.startsWith(`${SCENARIOS_MARKER}\n## Scenarios`));
    assert.match(comment, /### `scenario-comparison-comment`/);
    assert.match(comment, /Passes on the merge-base and at head/);
    assert.match(
      comment,
      /\| the pumphouse heater runs below 2 C \| passed at 0\.0 min \| passed at 0\.0 min \|/,
    );
    assert.match(
      comment,
      /\| \*\*Took\*\*, `up.sh` included \| 6 min 22 s \| 6 min 22 s \|/,
    );
    assert.match(
      comment,
      /\| `pumphouse\/heater` \| 2\.0 min \| 2\.0 min \| none \|/,
    );
    assert.match(
      comment,
      /\| pumphouse \| 4 C and up \| 1\.0 min of 2\.0 min \| 1\.0 min of 2\.0 min \| 3\.0 C, 1\.0 C below 4 C \| 3\.0 C, 1\.0 C below 4 C \|/,
    );
    assert.match(
      comment,
      /\| greenhouse \| up to 30 C \|.*\| 10\.0 C \| 10\.0 C \|/,
    );
    assert.doesNotMatch(comment, /greenhouse\/none/);
    assert.match(
      comment,
      /\[chart\]\(https:\/\/media\.example\/pr\/206\/bbbbbbb-run\/broker-restart-head-report\.html\)/,
    );
    assert.match(comment, /\[scenarios\.json\]/);
  });

  it('marks an expectation that fails at head, with its detail', () => {
    const head = buildSide('head', {
      runRecord: buildRunRecord({ heaterStatus: 'failed' }),
      exitCode: 1,
    });
    const comment = renderScenariosComment(compare(buildSide('base'), head));
    assert.match(comment, /\*\*Fails at head\*\*/);
    assert.match(
      comment,
      /\| passed at 0\.0 min \| \*\*failed\*\* at 0\.0 min: never ran \|/,
    );
  });

  it('says which side did not play, and its exit status', () => {
    const base = buildSide('base', { runRecord: null, exitCode: 2 });
    const comment = renderScenariosComment(compare(base, buildSide('head')));
    assert.match(comment, /\| did not play, exit 2 \| passed at 0\.0 min \|/);
  });

  it('links no files when nothing was uploaded', () => {
    const comment = renderScenariosComment(
      compare(buildSide('base'), buildSide('head')),
    );
    assert.doesNotMatch(comment, /\[chart\]|\[scenarios\.json\]/);
  });
});

describe('buildScenarioManifestItems', () => {
  it("records one item per planned id, with the data, each side's chart and run, and the time each took", () => {
    const mediaUrl = 'https://media.example/run';
    const [item] = buildScenarioManifestItems(
      compare(buildSide('base'), buildSide('head')),
      {
        dataUrl: `${mediaUrl}/scenarios.json`,
        mediaUrl,
      },
    );
    assert.equal(item.id, 'scenario-comparison-comment');
    assert.equal(item.kind, 'scenario-comparison');
    assert.equal(item.commit, HEAD_COMMIT);
    assert.equal(item.commentMarker, SCENARIOS_MARKER);
    assert.deepEqual(item.files, {
      data: `${mediaUrl}/scenarios.json`,
      'broker-restart-base-report': `${mediaUrl}/broker-restart-base-report.html`,
      'broker-restart-base-run': `${mediaUrl}/broker-restart-base-run.json`,
      'broker-restart-head-report': `${mediaUrl}/broker-restart-head-report.html`,
      'broker-restart-head-run': `${mediaUrl}/broker-restart-head-run.json`,
    });
    assert.equal(
      item.summary,
      'broker-restart: 2 of 2 expectations pass on the merge-base in 6 min 22 s, 2 of 2 expectations pass at head in 6 min 22 s',
    );
  });

  it('links no files for a side that did not play, since it uploaded none', () => {
    const mediaUrl = 'https://media.example/run';
    const [item] = buildScenarioManifestItems(
      compare(
        buildSide('base', { runRecord: null, exitCode: 2 }),
        buildSide('head'),
      ),
      { dataUrl: `${mediaUrl}/scenarios.json`, mediaUrl },
    );
    assert.deepEqual(Object.keys(item.files), [
      'data',
      'broker-restart-head-report',
      'broker-restart-head-run',
    ]);
  });
});

describe('formatting', () => {
  it('writes a duration in minutes and seconds', () => {
    assert.equal(formatDuration(45), '45 s');
    assert.equal(formatDuration(382), '6 min 22 s');
  });

  it('writes a band by whichever bounds it has', () => {
    assert.equal(describeBand({ lowC: 4, highC: 30 }), '4 to 30 C');
    assert.equal(describeBand({ lowC: null, highC: 30 }), 'up to 30 C');
    assert.equal(describeBand({ lowC: null, highC: null }), 'no band');
  });
});

describe('the scenarios a run plays', () => {
  it('plays each scenario once, however many items name it', () => {
    assert.deepEqual(
      listDistinctScenarios([
        { scenarios: ['cold-snap', 'broker-restart'] },
        { scenarios: ['broker-restart'] },
      ]),
      ['cold-snap', 'broker-restart'],
    );
  });

  it('knows a scenario by its file name in tools/sandbox/scenarios', () => {
    const scenariosDir = mkdtempSync(join(tmpdir(), 'scenarios-'));
    writeFileSync(join(scenariosDir, 'cold-snap.toml'), '');
    writeFileSync(join(scenariosDir, 'README.md'), '');
    assert.deepEqual(listKnownScenarioNames(scenariosDir), ['cold-snap']);
    assert.ok(listKnownScenarioNames().includes('broker-restart'));
  });

  it('warns about a planned scenario this checkout lacks, naming its item', () => {
    const plan = {
      evidence: [
        { id: 'tour', kind: 'terminal', details: {} },
        {
          id: 'cold-night',
          kind: 'scenario-comparison',
          details: { scenarios: ['cold-snap', 'heat-wave'] },
        },
      ],
    };
    assert.deepEqual(findUnknownScenarios(plan, ['cold-snap']), [
      'cold-night: tools/sandbox/scenarios has no scenario "heat-wave"',
    ]);
  });
});

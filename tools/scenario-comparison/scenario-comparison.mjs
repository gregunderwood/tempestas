export const SCENARIOS_MARKER = '<!-- showcase-scenarios -->';
export const SCENARIO_COMPARISON_KIND = 'scenario-comparison';
export const SIDES = ['base', 'head'];

// The Reports page's own cap, so a gap between looks is never read as time in range.
const LONGEST_HELD_MINUTES = 1;
const HEATING_ROLES = ['heater', 'heat_tape'];
const COOLING_ROLES = ['exhaust_fan'];
const THERMOSTAT_KIND = 'thermostat';
const UNASSIGNED_ROLE_SUFFIX = '/none';
const SHOWN_DECIMALS = 1;
const SECONDS_PER_MINUTE = 60;

export const VERDICT_STATUSES = {
  passed: 'passed',
  failed: 'failed',
  skipped: 'skipped',
  pending: 'pending',
};

export const OUTCOMES = {
  passesOnBothSides: 'passes-on-both-sides',
  passesOnlyAtHead: 'passes-only-at-head',
  passesAtHeadUnplayedAtBase: 'passes-at-head-unplayed-at-base',
  failsAtHead: 'fails-at-head',
  unplayedAtHead: 'unplayed-at-head',
};

const OUTCOME_LABELS = {
  [OUTCOMES.passesOnBothSides]: 'Passes on the merge-base and at head',
  [OUTCOMES.passesOnlyAtHead]:
    'Passes at head, and fails on the merge-base: this PR fixes what it checks',
  [OUTCOMES.passesAtHeadUnplayedAtBase]:
    'Passes at head; the merge-base could not play it, so there is nothing to compare',
  [OUTCOMES.failsAtHead]: '**Fails at head**',
  [OUTCOMES.unplayedAtHead]: '**Did not play at head**',
};

/** Where each zone's rules hold it, as the Reports page reads it: above the highest heat on-setpoint, below the lowest cool one. */
export function findZoneBands(snapshotRows) {
  return Object.fromEntries(
    snapshotRows
      .filter((row) => row.kind === 'row' && row.table === 'zones')
      .map((row) => [row.row.slug, findZoneBand(row.row.rules_config)]),
  );
}

function findZoneBand(rulesConfig) {
  const rules = rulesConfig?.rules ?? {};
  const heatOnSetpoints = findThermostatOnSetpoints(
    rules,
    HEATING_ROLES,
    'heat',
  );
  const coolOnSetpoints = findThermostatOnSetpoints(
    rules,
    COOLING_ROLES,
    'cool',
  );
  return {
    lowC: heatOnSetpoints.length > 0 ? Math.max(...heatOnSetpoints) : null,
    highC: coolOnSetpoints.length > 0 ? Math.min(...coolOnSetpoints) : null,
  };
}

function findThermostatOnSetpoints(rules, roles, mode) {
  return roles
    .map((role) => rules[role])
    .filter((rule) => rule?.kind === THERMOSTAT_KIND && rule.mode === mode)
    .map((rule) => rule.onAtC);
}

/** One side's run of one scenario. `runRecord` is its run.json, or null when scenario.sh left none. */
export function summarizeSide({
  scenario,
  label,
  commit,
  exitCode,
  seconds,
  runRecord,
  zoneBands,
}) {
  const side = { scenario, label, commit, exitCode, seconds };
  if (runRecord === null) {
    return {
      ...side,
      hasPlayed: false,
      verdicts: [],
      runtimeMinutesByRelay: {},
      zones: {},
    };
  }
  const heldObservations = holdEachObservation(runRecord.observations);
  return {
    ...side,
    hasPlayed: true,
    verdicts: runRecord.verdicts.map((verdict) => ({
      description: verdict.description,
      status: verdict.status,
      minute: verdict.minute,
      detail: verdict.detail,
    })),
    runtimeMinutesByRelay: sumRuntimeByRelay(heldObservations),
    zones: summarizeZones(heldObservations, zoneBands),
  };
}

function holdEachObservation(observations) {
  return observations.map((observation, position) => {
    const next = observations[position + 1];
    const heldMinutes = next
      ? Math.min(next.minute - observation.minute, LONGEST_HELD_MINUTES)
      : 0;
    return { observation, heldMinutes: Math.max(0, heldMinutes) };
  });
}

function sumRuntimeByRelay(heldObservations) {
  const runtimeMinutesByRelay = {};
  for (const { observation, heldMinutes } of heldObservations) {
    for (const [relay, isRunning] of Object.entries(
      observation.running ?? {},
    )) {
      if (isUnassignedOutput(relay)) continue;
      runtimeMinutesByRelay[relay] =
        (runtimeMinutesByRelay[relay] ?? 0) + (isRunning ? heldMinutes : 0);
    }
  }
  return roundEachMinutes(runtimeMinutesByRelay);
}

function isUnassignedOutput(relay) {
  return relay.endsWith(UNASSIGNED_ROLE_SUFFIX);
}

function summarizeZones(heldObservations, zoneBands) {
  const zones = {};
  for (const { observation, heldMinutes } of heldObservations) {
    for (const [zone, temperatureC] of Object.entries(
      observation.temps_c ?? {},
    )) {
      if (typeof temperatureC !== 'number') continue;
      const band = zoneBands[zone] ?? { lowC: null, highC: null };
      const summary = zones[zone] ?? {
        band,
        minutesInRange: 0,
        minutesObserved: 0,
        lowestC: temperatureC,
      };
      summary.minutesObserved += heldMinutes;
      if (isWithinBand(temperatureC, band))
        summary.minutesInRange += heldMinutes;
      summary.lowestC = Math.min(summary.lowestC, temperatureC);
      zones[zone] = summary;
    }
  }
  for (const summary of Object.values(zones)) {
    summary.minutesInRange = roundMinutes(summary.minutesInRange);
    summary.minutesObserved = roundMinutes(summary.minutesObserved);
  }
  return zones;
}

function isWithinBand(temperatureC, band) {
  const isBelow = band.lowC !== null && temperatureC < band.lowC;
  const isAbove = band.highC !== null && temperatureC > band.highC;
  return !isBelow && !isAbove;
}

export function hasEveryExpectationPassed(side) {
  return (
    side.hasPlayed &&
    side.verdicts.every((verdict) => verdict.status !== VERDICT_STATUSES.failed)
  );
}

export function judgeScenario(comparedScenario) {
  const { base, head } = comparedScenario;
  if (!head.hasPlayed) return OUTCOMES.unplayedAtHead;
  if (!hasEveryExpectationPassed(head)) return OUTCOMES.failsAtHead;
  if (!base.hasPlayed) return OUTCOMES.passesAtHeadUnplayedAtBase;
  if (!hasEveryExpectationPassed(base)) return OUTCOMES.passesOnlyAtHead;
  return OUTCOMES.passesOnBothSides;
}

export function buildComparison({
  items,
  sidesByScenario,
  baseCommit,
  headCommit,
  capturedAt,
}) {
  return {
    base: baseCommit,
    head: headCommit,
    capturedAt,
    items: items.map((item) => ({
      id: item.id,
      proves: item.proves,
      scenarios: item.scenarios.map((scenario) => {
        const compared = { scenario, ...sidesByScenario[scenario] };
        return { ...compared, outcome: judgeScenario(compared) };
      }),
    })),
  };
}

export function hasEveryScenarioPlayedAtHead(comparison) {
  return listComparedScenarios(comparison).every(
    (compared) => compared.outcome !== OUTCOMES.unplayedAtHead,
  );
}

export function hasEveryScenarioPassedAtHead(comparison) {
  return listComparedScenarios(comparison).every(hasPassedAtHead);
}

export function hasPassedAtHead(compared) {
  return (
    compared.outcome !== OUTCOMES.unplayedAtHead &&
    compared.outcome !== OUTCOMES.failsAtHead
  );
}

function listComparedScenarios(comparison) {
  return comparison.items.flatMap((item) => item.scenarios);
}

/** The published name of a side's file, unique within the run's media folder. */
export function mediaFileName(scenario, label, fileName) {
  return `${scenario}-${label}-${fileName}`;
}

export function buildScenarioManifestItems(comparison, { dataUrl, mediaUrl }) {
  return comparison.items.map((item) => ({
    id: item.id,
    kind: SCENARIO_COMPARISON_KIND,
    commit: comparison.head,
    capturedAt: comparison.capturedAt,
    commentMarker: SCENARIOS_MARKER,
    files: listItemFiles(item, { dataUrl, mediaUrl }),
    summary: item.scenarios.map(summarizeScenario).join('; '),
  }));
}

function listItemFiles(item, { dataUrl, mediaUrl }) {
  if (!dataUrl) return {};
  const files = { data: dataUrl };
  for (const compared of item.scenarios) {
    const { scenario } = compared;
    for (const label of listPlayedSides(compared)) {
      files[`${scenario}-${label}-report`] =
        `${mediaUrl}/${mediaFileName(scenario, label, 'report.html')}`;
      files[`${scenario}-${label}-run`] =
        `${mediaUrl}/${mediaFileName(scenario, label, 'run.json')}`;
    }
  }
  return files;
}

/** A side that did not play uploaded nothing, so it has no files to link. */
function listPlayedSides(compared) {
  return SIDES.filter((label) => compared[label].hasPlayed);
}

export function summarizeScenario(compared) {
  return `${compared.scenario}: ${describeSideResult(compared.base)} on the merge-base in ${formatDuration(compared.base.seconds)}, ${describeSideResult(compared.head)} at head in ${formatDuration(compared.head.seconds)}`;
}

function describeSideResult(side) {
  if (!side.hasPlayed) return `did not play (exit ${side.exitCode})`;
  const passedCount = side.verdicts.filter(
    (verdict) => verdict.status === VERDICT_STATUSES.passed,
  ).length;
  return `${passedCount} of ${side.verdicts.length} expectations pass`;
}

export function renderScenariosComment(comparison, { dataUrl, mediaUrl } = {}) {
  const lines = [
    SCENARIOS_MARKER,
    '## Scenarios',
    '',
    `Each scenario played on the merge-base, \`${shortCommit(comparison.base)}\`, and on this PR's head, \`${shortCommit(comparison.head)}\`, one after the other, each in its own virtual environment built from its own checkout's sample site. Both sides play head's scenario file, so they are judged by the same expectations. Runtime and time in range are read from each side's \`run.json\`, against the band the Reports page reads from each zone's rules. Run by \`tools/scenario-comparison/compare.sh\`.${dataUrl ? ` Every number: [scenarios.json](${dataUrl}).` : ''}`,
  ];
  for (const item of comparison.items) {
    lines.push('', `### \`${item.id}\``, '', item.proves);
    for (const compared of item.scenarios) {
      lines.push('', ...renderScenario(compared, comparison, mediaUrl));
    }
  }
  return lines.join('\n') + '\n';
}

function renderScenario(compared, comparison, mediaUrl) {
  const header = `| | Merge-base, \`${shortCommit(comparison.base)}\` | Head, \`${shortCommit(comparison.head)}\` |`;
  return [
    `#### \`${compared.scenario}\``,
    '',
    OUTCOME_LABELS[compared.outcome],
    '',
    header,
    '| --- | --- | --- |',
    ...renderExpectationRows(compared),
    `| **Took**, \`up.sh\` included | ${formatDuration(compared.base.seconds)} | ${formatDuration(compared.head.seconds)} |`,
    ...renderRuntimeTable(compared),
    ...renderZoneTable(compared),
    ...renderReportLinks(compared, mediaUrl),
  ];
}

function renderExpectationRows(compared) {
  return listExpectationDescriptions(compared).map(
    (description) =>
      `| ${escapeTableCell(description)} | ${describeVerdict(compared.base, description)} | ${describeVerdict(compared.head, description)} |`,
  );
}

function listExpectationDescriptions(compared) {
  const descriptions = [
    ...compared.head.verdicts,
    ...compared.base.verdicts,
  ].map((verdict) => verdict.description);
  return [...new Set(descriptions)];
}

function describeVerdict(side, description) {
  if (!side.hasPlayed) return `did not play, exit ${side.exitCode}`;
  const verdict = side.verdicts.find(
    (candidate) => candidate.description === description,
  );
  if (!verdict) return 'not judged';
  const at =
    verdict.minute === null ? '' : ` at ${formatMinutes(verdict.minute)}`;
  const detail = verdict.detail ? `: ${escapeTableCell(verdict.detail)}` : '';
  if (verdict.status === VERDICT_STATUSES.failed)
    return `**failed**${at}${detail}`;
  if (verdict.status === VERDICT_STATUSES.pending) return `undecided${detail}`;
  return `${verdict.status}${at}`;
}

function renderRuntimeTable(compared) {
  const relays = listKeys(compared, (side) => side.runtimeMinutesByRelay);
  if (relays.length === 0) return [];
  return [
    '',
    '| Equipment runtime | Merge-base | Head | Change |',
    '| --- | --- | --- | --- |',
    ...relays.map((relay) => {
      const baseMinutes = compared.base.runtimeMinutesByRelay[relay];
      const headMinutes = compared.head.runtimeMinutesByRelay[relay];
      return `| \`${relay}\` | ${formatOptionalMinutes(baseMinutes)} | ${formatOptionalMinutes(headMinutes)} | ${formatChange(baseMinutes, headMinutes, ' min')} |`;
    }),
  ];
}

function renderZoneTable(compared) {
  const zones = listKeys(compared, (side) => side.zones);
  if (zones.length === 0) return [];
  return [
    '',
    '| Zone | Band | In range, merge-base | In range, head | Lowest, merge-base | Lowest, head |',
    '| --- | --- | --- | --- | --- | --- |',
    ...zones.map((zone) => {
      const baseZone = compared.base.zones[zone];
      const headZone = compared.head.zones[zone];
      return `| ${zone} | ${describeBands(baseZone, headZone)} | ${formatTimeInRange(baseZone)} | ${formatTimeInRange(headZone)} | ${describeLowest(baseZone)} | ${describeLowest(headZone)} |`;
    }),
  ];
}

function describeBands(baseZone, headZone) {
  const headBand = describeBand(headZone?.band);
  const baseBand = describeBand(baseZone?.band);
  if (!baseZone || !headZone || baseBand === headBand)
    return headZone ? headBand : baseBand;
  return `${headBand} (merge-base: ${baseBand})`;
}

export function describeBand(band) {
  if (!band || (band.lowC === null && band.highC === null)) return 'no band';
  if (band.highC === null) return `${band.lowC} C and up`;
  if (band.lowC === null) return `up to ${band.highC} C`;
  return `${band.lowC} to ${band.highC} C`;
}

function formatTimeInRange(zone) {
  if (!zone) return 'not seen';
  return `${formatMinutes(zone.minutesInRange)} of ${formatMinutes(zone.minutesObserved)}`;
}

function renderReportLinks(compared, mediaUrl) {
  if (!mediaUrl) return [];
  const links = listPlayedSides(compared).map((label) => {
    const sideName = label === 'base' ? 'Merge-base' : 'Head';
    return `${sideName}: [chart](${mediaUrl}/${mediaFileName(compared.scenario, label, 'report.html')}), [run.json](${mediaUrl}/${mediaFileName(compared.scenario, label, 'run.json')})`;
  });
  return links.length === 0 ? [] : ['', links.join(' · ')];
}

function listKeys(compared, pickRecord) {
  return [
    ...new Set(
      SIDES.flatMap((label) => Object.keys(pickRecord(compared[label]))),
    ),
  ].sort();
}

function formatChange(baseValue, headValue, unit) {
  if (baseValue === undefined || headValue === undefined) return '';
  const change = roundMinutes(headValue - baseValue);
  if (change === 0) return 'none';
  return `${change > 0 ? '+' : ''}${change.toFixed(SHOWN_DECIMALS)}${unit}`;
}

function formatOptionalMinutes(minutes) {
  return minutes === undefined ? 'not wired' : formatMinutes(minutes);
}

function formatMinutes(minutes) {
  return `${minutes.toFixed(SHOWN_DECIMALS)} min`;
}

function describeLowest(zone) {
  if (!zone) return 'not seen';
  const lowest = formatTemperature(zone.lowestC);
  if (zone.band.lowC === null) return lowest;
  const margin = formatTemperature(Math.abs(zone.lowestC - zone.band.lowC));
  const side = zone.lowestC < zone.band.lowC ? 'below' : 'above';
  return `${lowest}, ${margin} ${side} ${zone.band.lowC} C`;
}

function formatTemperature(temperatureC) {
  return `${temperatureC.toFixed(SHOWN_DECIMALS)} C`;
}

export function formatDuration(seconds) {
  const wholeSeconds = Math.round(seconds);
  const minutes = Math.floor(wholeSeconds / SECONDS_PER_MINUTE);
  const remainder = wholeSeconds % SECONDS_PER_MINUTE;
  return minutes === 0 ? `${remainder} s` : `${minutes} min ${remainder} s`;
}

function roundEachMinutes(minutesByKey) {
  return Object.fromEntries(
    Object.entries(minutesByKey).map(([key, minutes]) => [
      key,
      roundMinutes(minutes),
    ]),
  );
}

function roundMinutes(minutes) {
  const scale = 10 ** SHOWN_DECIMALS;
  return Math.round(minutes * scale) / scale;
}

function escapeTableCell(text) {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function shortCommit(commit) {
  return commit.slice(0, 7);
}

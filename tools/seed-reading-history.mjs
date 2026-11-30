#!/usr/bin/env node
// Writes 30 days of simulated temperature readings for every probe in a dev or screenshot database.
// When and how to use it: docs/Testing.md.
import {
  DEVELOPMENT_DATABASE_CONTAINER,
  DEVELOPMENT_DATABASE_RULE,
} from './lib/development-database.mjs';
import {
  explainDevelopmentDatabaseRefusal,
  readJson,
  runSql,
} from './lib/development-database-psql.mjs';
import { HISTORY_DAYS } from './lib/history-window.mjs';
import { readProbesWithRealReadings } from './lib/probes-psql.mjs';
import {
  buildFindZoneRulesSql,
  buildReplaceReadingsSql,
  buildReplaceStalePeriodsSql,
  SEEDED_BOOT_ID,
} from './lib/reading-history-sql.mjs';
import { buildOutageStalePeriods } from './lib/simulated-stale-sensor-periods.mjs';
import {
  buildSimulatedReadings,
  READING_INTERVAL_MINUTES,
} from './lib/simulated-readings.mjs';

const USAGE = `Usage: tools/seed-reading-history.mjs <database>

Writes ${HISTORY_DAYS} days of sensor_readings, one every ${READING_INTERVAL_MINUTES} minute, for every probe that has
reported in <database>, in the ${DEVELOPMENT_DATABASE_CONTAINER} container. Coldest before dawn and warmest
mid-afternoon in the zone's timezone, with the same cold nights the runtime history heats through,
two of them near 0 °C. The outage night is also written as a stale-sensor period for each role
its node's zone owns, when no other node reads that zone. Each probe's seed ends at its first real reading in the window, and its rows
carry boot_id '${SEEDED_BOOT_ID}', so a rerun replaces only them and never touches a real reading.

${DEVELOPMENT_DATABASE_RULE}`;

try {
  main();
} catch (error) {
  fail(error.message);
}

function main() {
  const databaseName = parseArguments(process.argv.slice(2));
  requireDevelopmentDatabase(databaseName);
  const now = new Date();
  const probes = readProbesWithRealReadings(databaseName, now);
  if (probes.length === 0) {
    fail(
      `${databaseName} has no probe with a reading in the last ${HISTORY_DAYS} days to seed.`,
    );
  }
  const probeReadings = buildSimulatedReadings({ probes, now });
  runSql(databaseName, buildReplaceReadingsSql(probeReadings));
  describeWhatWasWritten(databaseName, probeReadings);
  seedOutageStalePeriods(databaseName, probes, now);
}

function seedOutageStalePeriods(databaseName, probes, now) {
  const zones = readJson(databaseName, buildFindZoneRulesSql());
  const outage = buildOutageStalePeriods({ probes, zones, now });
  if (!outage) {
    console.log(
      'seed-reading-history: no stale-sensor period, since the outage node has no zone of its own to go stale.',
    );
    return;
  }
  runSql(databaseName, buildReplaceStalePeriodsSql(outage));
  console.log(
    `seed-reading-history: wrote ${outage.periods.length} stale-sensor period(s) for the outage night.`,
  );
}

function parseArguments(argumentsAfterScript) {
  if (
    argumentsAfterScript.length !== 1 ||
    argumentsAfterScript[0].startsWith('-')
  ) {
    console.error(USAGE);
    process.exit(2);
  }
  return argumentsAfterScript[0];
}

function requireDevelopmentDatabase(databaseName) {
  const refusal = explainDevelopmentDatabaseRefusal(databaseName);
  if (refusal) fail(`${refusal}\n\n${USAGE}`);
}

function describeWhatWasWritten(databaseName, probeReadings) {
  for (const { probe, rows } of probeReadings) {
    console.log(
      `seed-reading-history: ${probe.nodeId}/${probe.sensorId}: ${rows.length} readings, up to its first real one at ${probe.firstRealReading.at.toISOString()}.`,
    );
  }
  const rowCount = probeReadings.reduce(
    (total, readings) => total + readings.rows.length,
    0,
  );
  console.log(
    `seed-reading-history: wrote ${rowCount} readings for ${probeReadings.length} probe(s) in ${databaseName}.`,
  );
}

function fail(reason) {
  console.error(`seed-reading-history: ${reason}`);
  process.exit(1);
}

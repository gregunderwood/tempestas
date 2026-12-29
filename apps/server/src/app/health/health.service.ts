import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  buildSensorKey,
  formatHubContract,
  HUB_CONTRACT,
  type HealthReport,
  type NoProgressControl,
  type QuietSensor,
  type ReleaseStatus,
  type RisingMetric,
  type RulesEvaluation,
  type StuckOnControl,
  type EnvironmentName,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import { DivergenceLog } from '../common/divergence-log';
import { EnvironmentSetting } from '../common/environment-setting';
import {
  MILLISECONDS_PER_SECOND,
  SECONDS_PER_DAY,
  SECONDS_PER_MINUTE,
} from '../common/time-units';
import { NodesService } from '../nodes/nodes.service';
import {
  PRODUCT_VERSION_FILE,
  RELEASE_ID_FILE,
  readReleaseFile,
} from '../common/release-files';
import { SensorReadingEntity } from '../readings/models';
import {
  QuietSensors,
  READINGS_STALE_AFTER_SECONDS,
  secondsSince,
} from '../readings/quiet-sensors';
import { RulesService } from '../rules/rules.service';
import { PROGRESS_THRESHOLDS } from '../rules/no-progress-check';
import { SystemStatusService } from '../system/system-status.service';
import {
  collectRolesWithNoSensor,
  collectStaleRoles,
} from '../rules/stale-roles';
import { RISE_THRESHOLDS } from '../rules/stuck-on-check';
import { describeTimezoneDisagreement } from './timezone-agreement';
import { TimezoneCheckService } from './timezone-check.service';

// No fresh evaluation is a greenhouse running open-loop, just as no fresh reading is.
export const EVALUATION_STALE_AFTER_SECONDS = 60;

// Read once: a release's code never changes under a running server.
const RELEASE_ID = readReleaseFile(RELEASE_ID_FILE);
const PRODUCT_VERSION = readReleaseFile(PRODUCT_VERSION_FILE);
const HUB_CONTRACT_VERSION = formatHubContract(HUB_CONTRACT);

// A day, so an overnight failsafe is still reported in the morning and then clears on its own.
const DIVERGENCE_WINDOW_SECONDS = SECONDS_PER_DAY;

// A pending node is the admission gate working, so it is told but does not degrade the verdict.
const AWAITING_ADMISSION = 'awaiting admission';

const RISE_WORDS: Readonly<Record<RisingMetric, (risenBy: number) => string>> =
  {
    co2: (risenBy) => `CO2 has risen ${Math.round(risenBy)} ppm`,
    temperature: (risenBy) => `temperature has risen ${risenBy.toFixed(1)} °C`,
  };

const CHANGE_WORDS: Readonly<
  Record<RisingMetric, (risenBy: number) => string>
> = {
  co2: (risenBy) =>
    risenBy < 0
      ? `CO2 has fallen ${Math.round(-risenBy)} ppm`
      : `CO2 has risen only ${Math.round(risenBy)} ppm`,
  temperature: (risenBy) =>
    risenBy < 0
      ? `temperature has fallen ${(-risenBy).toFixed(1)} °C`
      : `temperature has risen only ${risenBy.toFixed(1)} °C`,
};

@Injectable()
export class HealthService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(SensorReadingEntity)
    private readonly readings: Repository<SensorReadingEntity>,
    private readonly nodes: NodesService,
    private readonly rules: RulesService,
    private readonly clock: Clock,
    private readonly divergences: DivergenceLog,
    private readonly timezones: TimezoneCheckService,
    private readonly environment: EnvironmentSetting,
    private readonly quietSensors: QuietSensors,
    private readonly systemStatus: SystemStatusService,
  ) {}

  async check(): Promise<HealthReport> {
    const now = this.clock.now();

    // Without the database, report what is knowable rather than a 500.
    if (!(await this.isDatabaseReachable())) {
      return unreachableDatabaseReport(
        this.environment.name,
        this.systemStatus.findReleaseStatus(),
      );
    }

    const problems: string[] = [];
    const counts = await this.nodes.countNodes();

    const latestReadingAt = await this.findLatestReadingAt();
    const readingAge = latestReadingAt
      ? secondsSince(latestReadingAt, now)
      : null;
    problems.push(...describeReadingAge(readingAge));

    for (const sensor of await this.quietSensors.find(now)) {
      problems.push(describeQuietSensor(sensor, now));
    }

    const evaluations = this.rules.findLastEvaluations();
    const evaluatedAt = newestEvaluatedAt(evaluations);
    const evaluationAge = evaluatedAt ? secondsSince(evaluatedAt, now) : null;
    problems.push(...describeEvaluationAge(evaluationAge));

    for (const [slug, reason] of this.rules.findFailingZones()) {
      problems.push(`zone "${slug}" is not being evaluated: ${reason}`);
    }

    problems.push(...this.rules.findStuckOnControls().map(describeStuckOn));
    problems.push(
      ...this.rules.findNoProgressControls().map(describeNoProgress),
    );

    const staleRoles = collectStaleRoles(evaluations);
    const rolesWithNoSensor = collectRolesWithNoSensor(evaluations);
    problems.push(...describeStaleZones(evaluations));
    problems.push(...describeZonesWithNoSensor(evaluations));
    if (counts.pending > 0) {
      problems.push(`${counts.pending} node(s) ${AWAITING_ADMISSION}`);
    }

    problems.push(...this.describeRecentDivergences(now));
    problems.push(
      ...this.timezones.findDisagreements().map(describeTimezoneDisagreement),
    );

    return {
      status: problems.some(isDegrading) ? 'degraded' : 'ok',
      db: true,
      environment: this.environment.name,
      releaseId: RELEASE_ID,
      productVersion: PRODUCT_VERSION,
      hubContract: HUB_CONTRACT_VERSION,
      release: this.systemStatus.findReleaseStatus(),
      uptimeSeconds: Math.round(process.uptime()),
      nodes: counts,
      readings: {
        latestAt: latestReadingAt?.toISOString() ?? null,
        ageSeconds: readingAge,
      },
      rules: {
        lastEvaluationAt: evaluatedAt?.toISOString() ?? null,
        ageSeconds: evaluationAge,
        staleRoles,
        rolesWithNoSensor,
      },
      problems,
    };
  }

  private async isDatabaseReachable(): Promise<boolean> {
    try {
      await this.dataSource.query('select 1');
      return true;
    } catch {
      return false;
    }
  }

  private async findLatestReadingAt(): Promise<Date | null> {
    const latestReading = await this.readings
      .createQueryBuilder('reading')
      .select('MAX(reading.createdAt)', 'latest')
      .getRawOne<{ latest: Date | string | null }>();
    return latestReading?.latest ? new Date(latestReading.latest) : null;
  }

  // Bounded because this log does not survive a restart; the journal's ERROR lines are the durable record.
  private describeRecentDivergences(now: Date): string[] {
    const recent = this.divergences
      .findSince(secondsBefore(now, DIVERGENCE_WINDOW_SECONDS))
      .filter((divergence) => !divergence.isExplainedByReboot);
    if (recent.length === 0) {
      return [];
    }
    const deviceNames = [
      ...new Set(recent.map((divergence) => divergence.deviceName)),
    ];
    return [
      `hardware/database divergence corrected for: ${deviceNames.join(', ')}`,
    ];
  }
}

function unreachableDatabaseReport(
  environment: EnvironmentName,
  release: ReleaseStatus | null,
): HealthReport {
  return {
    status: 'degraded',
    db: false,
    environment,
    releaseId: RELEASE_ID,
    productVersion: PRODUCT_VERSION,
    hubContract: HUB_CONTRACT_VERSION,
    release,
    uptimeSeconds: Math.round(process.uptime()),
    nodes: { total: 0, online: 0, pending: 0 },
    readings: { latestAt: null, ageSeconds: null },
    rules: {
      lastEvaluationAt: null,
      ageSeconds: null,
      staleRoles: [],
      rolesWithNoSensor: [],
    },
    problems: ['database unreachable'],
  };
}

function describeReadingAge(readingAge: number | null): string[] {
  if (readingAge === null) {
    return ['no readings have ever been persisted'];
  }
  if (readingAge > READINGS_STALE_AFTER_SECONDS) {
    return [`newest reading is ${readingAge}s old`];
  }
  return [];
}

function describeEvaluationAge(evaluationAge: number | null): string[] {
  if (evaluationAge === null) {
    return ['the rules engine has not evaluated yet'];
  }
  if (evaluationAge > EVALUATION_STALE_AFTER_SECONDS) {
    return [`last rules evaluation was ${evaluationAge}s ago`];
  }
  return [];
}

function newestEvaluatedAt(evaluations: RulesEvaluation[]): Date | null {
  return evaluations[0] ? new Date(evaluations[0].evaluatedAt) : null;
}

function isDegrading(problem: string): boolean {
  return !problem.includes(AWAITING_ADMISSION);
}

function secondsBefore(now: Date, seconds: number): Date {
  return new Date(now.getTime() - seconds * MILLISECONDS_PER_SECOND);
}

function describeQuietSensor(sensor: QuietSensor, now: Date): string {
  const sensorKey = buildSensorKey(sensor);
  if (sensor.lastReadingAt === null) {
    return `sensor ${sensorKey} has not reported in the last day: ${sensor.reason}`;
  }
  const age = secondsSince(new Date(sensor.lastReadingAt), now);
  return `sensor ${sensorKey} has not reported for ${age}s`;
}

// Per zone, because two zones can each have a heater and the role alone does not say which.
function describeStaleZones(evaluations: RulesEvaluation[]): string[] {
  return evaluations
    .filter((evaluation) => evaluation.staleRoles.length > 0)
    .map(
      (evaluation) =>
        `stale sensors in zone "${evaluation.zoneSlug}" for: ${evaluation.staleRoles.join(', ')}`,
    );
}

// Worded apart from stale: a quiet sensor wants a node looked at, a missing one wants one put in the zone.
function describeZonesWithNoSensor(evaluations: RulesEvaluation[]): string[] {
  return evaluations
    .filter((evaluation) => evaluation.rolesWithNoSensor.length > 0)
    .map(
      (evaluation) =>
        `no sensor in zone "${evaluation.zoneSlug}" for: ${evaluation.rolesWithNoSensor.join(', ')}`,
    );
}

// The role by name, which is what the burner-sticks-on scenario and anyone grepping the journal look for.
function describeStuckOn(control: StuckOnControl): string {
  const rise = RISE_WORDS[control.metric](control.risenBy);
  const windowMinutes =
    RISE_THRESHOLDS[control.metric].windowSeconds / SECONDS_PER_MINUTE;
  return `${control.role} in zone "${control.zoneSlug}" is still running after it was turned off at ${control.turnedOffAt}: ${rise} over the last ${windowMinutes} min`;
}

// Named like the stuck-on problem, which is what the burner-will-not-light scenario looks for.
function describeNoProgress(control: NoProgressControl): string {
  const change = CHANGE_WORDS[control.metric](control.risenBy);
  const windowMinutes =
    PROGRESS_THRESHOLDS[control.metric].windowSeconds / SECONDS_PER_MINUTE;
  return `${control.role} in zone "${control.zoneSlug}" has run since ${control.turnedOnAt} without its zone rising: ${change} over the last ${windowMinutes} min`;
}

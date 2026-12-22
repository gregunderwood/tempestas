import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ApiErrorCode,
  CALIBRATION_OFFSET_DECIMALS,
  CALIBRATION_OFFSET_LIMITS,
  CalibrationMethod,
  GAUGE_METRICS,
  buildSensorKey,
  isCalibratedMetric,
  type CalibrationChange,
  type CalibrationProposal,
  type CalibrationProposalRequest,
  type CalibrationReference,
  type ConfirmCalibrationsRequest,
  type MetricKey,
  type SensorAddress,
  type SensorCalibration,
} from '@tempestas/domain';
import { Clock } from '../common/clock';
import { assertIsLeader } from '../common/assert-is-leader';
import { roundTo } from '../common/rounding';
import { MILLISECONDS_PER_MINUTE } from '../common/time-units';
import { HardwareService } from '../hardware/hardware.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { CalibrationOffsets } from './calibration-offsets';
import {
  isSameSensor,
  proposeOffsets,
  type SensorWindow,
} from './calibration-proposal';
import {
  CalibrationStore,
  type CalibrationWrite,
  type KnownNode,
  type TimeWindow,
} from './calibration-store';

/** The newest changes a page is sent; the log itself is never pruned. */
export const RECENT_CHANGES_LIMIT = 100;

/** One sensor alone has nothing to be compared with. */
export const FEWEST_SENSORS_IN_A_MEDIUM = 2;

const LEADER_ONLY_ACTION = 'calibrates sensors';

interface ResolvedSensor {
  node: KnownNode;
  sensorId: string;
}

@Injectable()
export class CalibrationsService {
  private readonly logger = new Logger(CalibrationsService.name);

  constructor(
    private readonly store: CalibrationStore,
    private readonly offsets: CalibrationOffsets,
    private readonly hardware: HardwareService,
    private readonly clock: Clock,
    private readonly realtime: RealtimeGateway,
  ) {}

  listCalibrations(): Promise<SensorCalibration[]> {
    return this.store.listCalibrations();
  }

  listRecentChanges(): Promise<CalibrationChange[]> {
    return this.store.listChanges(RECENT_CHANGES_LIMIT);
  }

  async propose(
    request: CalibrationProposalRequest,
  ): Promise<CalibrationProposal> {
    requireCalibratedMetric(request.metric);
    refuseFewerThanTwoSensors(request.sensors);
    refuseRepeatedSensors(request.sensors);
    refuseReferenceOutsideMedium(request.reference, request.sensors);

    const window = this.windowEndingNow(request.windowMinutes);
    const calibrations = await this.store.listCalibrations();
    const windows: SensorWindow[] = [];
    for (const address of request.sensors) {
      const sensor = await this.resolveReportedSensor(address);
      windows.push({
        ...address,
        samples: await this.readSamplesInWindow(sensor, request, window),
        currentOffset: findOffset(calibrations, address, request.metric),
      });
    }

    const proposed = proposeOffsets({
      metric: request.metric,
      reference: request.reference,
      windows,
      ...window,
    });
    return {
      metric: request.metric,
      windowMinutes: request.windowMinutes,
      reference: request.reference,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      ...proposed,
    };
  }

  async confirm(
    request: ConfirmCalibrationsRequest,
  ): Promise<SensorCalibration[]> {
    assertIsLeader(this.hardware.isLeader, LEADER_ONLY_ACTION);
    requireCalibratedMetric(request.metric);
    refuseNoOffsets(request.offsets);
    refuseRepeatedSensors(request.offsets);
    for (const confirmed of request.offsets) {
      refuseBeyondLimit(request.metric, confirmed.offset, confirmed);
    }

    const writes: CalibrationWrite[] = [];
    for (const confirmed of request.offsets) {
      const sensor = await this.resolveReportedSensor(confirmed);
      writes.push({
        ...sensor,
        metric: request.metric,
        newOffset: roundOffset(request.metric, confirmed.offset),
        method: CalibrationMethod.SameMedium,
      });
    }
    await this.saveAndAnnounce(writes);
    return this.listCalibrationsOf(request.offsets, request.metric);
  }

  async setByHand(
    nodeUuid: string,
    sensorId: string,
    metric: string,
    offset: number,
  ): Promise<SensorCalibration> {
    assertIsLeader(this.hardware.isLeader, LEADER_ONLY_ACTION);
    const calibratedMetric = requireCalibratedMetric(metric);
    const node = await this.requireNodeById(nodeUuid);
    refuseBeyondLimit(calibratedMetric, offset, {
      nodeId: node.slug,
      sensorId,
    });
    const sensor = await this.resolveReportedSensor({
      nodeId: node.slug,
      sensorId,
    });

    await this.saveAndAnnounce([
      {
        ...sensor,
        metric: calibratedMetric,
        newOffset: roundOffset(calibratedMetric, offset),
        method: CalibrationMethod.ByHand,
      },
    ]);
    const [calibration] = await this.listCalibrationsOf(
      [{ nodeId: node.slug, sensorId }],
      calibratedMetric,
    );
    return calibration;
  }

  async clear(
    nodeUuid: string,
    sensorId: string,
    metric: string,
  ): Promise<void> {
    assertIsLeader(this.hardware.isLeader, LEADER_ONLY_ACTION);
    const calibratedMetric = requireCalibratedMetric(metric);
    const node = await this.requireNodeById(nodeUuid);
    const changes = await this.saveAndAnnounce([
      {
        node,
        sensorId,
        metric: calibratedMetric,
        newOffset: null,
        method: CalibrationMethod.ByHand,
      },
    ]);
    if (changes.length === 0) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message: `${describeSensor({ nodeId: node.slug, sensorId })} has no ${calibratedMetric} calibration to clear.`,
      });
    }
  }

  // Forgotten before it is announced, so the first reading a browser sees after the event is corrected.
  private async saveAndAnnounce(
    writes: readonly CalibrationWrite[],
  ): Promise<CalibrationChange[]> {
    const changes = await this.store.saveChanges(writes, this.clock.now());
    if (changes.length === 0) return changes;
    this.offsets.forget();
    for (const change of changes) {
      this.logger.log(describeChange(change));
    }
    this.realtime.publishCalibrationsChanged({
      calibrations: await this.store.listCalibrations(),
      changes,
    });
    return changes;
  }

  private async listCalibrationsOf(
    sensors: readonly SensorAddress[],
    metric: MetricKey,
  ): Promise<SensorCalibration[]> {
    const keys = new Set(sensors.map(buildSensorKey));
    return (await this.store.listCalibrations()).filter(
      (calibration) =>
        calibration.metric === metric && keys.has(buildSensorKey(calibration)),
    );
  }

  private async resolveReportedSensor(
    address: SensorAddress,
  ): Promise<ResolvedSensor> {
    const node = await this.store.findNodeBySlug(address.nodeId);
    if (!node) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message: `No node "${address.nodeId}".`,
      });
    }
    const isKnown =
      isDeclaredSensor(node, address.sensorId) ||
      (await this.store.hasSensorReported(node, address.sensorId));
    if (!isKnown) {
      throw new NotFoundException({
        code: ApiErrorCode.NotFound,
        message: `${describeSensor(address)} has never reported.`,
      });
    }
    return { node, sensorId: address.sensorId };
  }

  private async requireNodeById(nodeUuid: string): Promise<KnownNode> {
    const node = await this.store.findNodeById(nodeUuid);
    if (node) return node;
    throw new NotFoundException({
      code: ApiErrorCode.NotFound,
      message: `No node ${nodeUuid}.`,
    });
  }

  private async readSamplesInWindow(
    sensor: ResolvedSensor,
    request: CalibrationProposalRequest,
    window: TimeWindow,
  ): Promise<SensorWindow['samples']> {
    const samples = await this.store.readRawSamples(
      sensor.node,
      sensor.sensorId,
      request.metric,
      window,
    );
    if (samples.length > 0) return samples;
    throw new NotFoundException({
      code: ApiErrorCode.NotFound,
      message: `${describeSensor({ nodeId: sensor.node.slug, sensorId: sensor.sensorId })} has no ${request.metric} readings in the last ${request.windowMinutes} minutes.`,
    });
  }

  private windowEndingNow(windowMinutes: number): TimeWindow {
    const to = this.clock.now();
    const from = new Date(
      to.getTime() - windowMinutes * MILLISECONDS_PER_MINUTE,
    );
    return { from, to };
  }
}

function refuseFewerThanTwoSensors(sensors: readonly SensorAddress[]): void {
  if (sensors.length >= FEWEST_SENSORS_IN_A_MEDIUM) return;
  throw validationFailed(
    `Choose at least ${FEWEST_SENSORS_IN_A_MEDIUM} sensors in the same medium; one alone has nothing to be compared with.`,
  );
}

function refuseNoOffsets(offsets: readonly SensorAddress[]): void {
  if (offsets.length > 0) return;
  throw validationFailed('Confirm at least one offset.');
}

function refuseRepeatedSensors(sensors: readonly SensorAddress[]): void {
  const keys = sensors.map(buildSensorKey);
  const repeated = keys.find((key, position) => keys.indexOf(key) !== position);
  if (repeated === undefined) return;
  throw validationFailed(`${repeated} is listed more than once.`);
}

function refuseReferenceOutsideMedium(
  reference: CalibrationReference,
  sensors: readonly SensorAddress[],
): void {
  if (reference === 'mean') return;
  if (!isSensorAddress(reference)) {
    throw validationFailed(
      'The reference is "mean" or one sensor, as { nodeId, sensorId }.',
    );
  }
  if (sensors.some((sensor) => isSameSensor(sensor, reference))) return;
  throw validationFailed(
    `The reference ${describeSensor(reference)} must be one of the sensors in the medium.`,
  );
}

function refuseBeyondLimit(
  metric: MetricKey,
  offset: number,
  sensor: SensorAddress,
): void {
  const limit = CALIBRATION_OFFSET_LIMITS[metric];
  if (Math.abs(offset) <= limit) return;
  const unit = GAUGE_METRICS[metric].unit;
  throw new BadRequestException({
    code: ApiErrorCode.CalibrationBeyondLimit,
    message: `An offset of ${offset} ${unit} for ${describeSensor(sensor)} is beyond the ${limit} ${unit} limit for ${metric}; an error that large points to a faulty sensor.`,
    details: { metric, offset, limit },
  });
}

function requireCalibratedMetric(metric: string): MetricKey {
  if (isCalibratedMetric(metric)) return metric;
  throw validationFailed(
    `"${metric}" is not a metric; use temperature, humidity or co2.`,
  );
}

function isSensorAddress(candidate: unknown): candidate is SensorAddress {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const { nodeId, sensorId } = candidate as Record<string, unknown>;
  return typeof nodeId === 'string' && typeof sensorId === 'string';
}

function isDeclaredSensor(node: KnownNode, sensorId: string): boolean {
  return (node.capabilities?.sensors ?? []).some(
    (sensor) => sensor.sensorId === sensorId,
  );
}

function findOffset(
  calibrations: readonly SensorCalibration[],
  sensor: SensorAddress,
  metric: MetricKey,
): number | null {
  const calibration = calibrations.find(
    (candidate) =>
      candidate.metric === metric && isSameSensor(candidate, sensor),
  );
  return calibration?.offset ?? null;
}

function roundOffset(metric: MetricKey, offset: number): number {
  return roundTo(offset, CALIBRATION_OFFSET_DECIMALS[metric]);
}

function describeSensor(sensor: SensorAddress): string {
  return buildSensorKey(sensor);
}

function describeChange(change: CalibrationChange): string {
  const sensor = describeSensor(change);
  return `Calibration of ${sensor} ${change.metric} changed from ${change.oldOffset ?? 'none'} to ${change.newOffset ?? 'none'} (${change.method})`;
}

function validationFailed(message: string): BadRequestException {
  return new BadRequestException({
    code: ApiErrorCode.ValidationFailed,
    message,
  });
}

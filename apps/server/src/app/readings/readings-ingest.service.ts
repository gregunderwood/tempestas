import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Subscription } from 'rxjs';
import {
  applyOffsets,
  type MeasuredValues,
} from '../calibrations/apply-calibration';
import { CalibrationOffsets } from '../calibrations/calibration-offsets';
import { Clock } from '../common/clock';
import { describeError } from '../common/describe-error';
import {
  HardwareService,
  type SensorRefusal,
  type SensorSample,
} from '../hardware/hardware.service';
import { NodesService, type SampleRejection } from '../nodes/nodes.service';
import { QuietSensors } from './quiet-sensors';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { NodeEntity } from '../nodes/models';
import { SensorReadingEntity } from './models';

export type IngestResult = 'persisted' | 'duplicate' | 'discarded';
export type RefusalResult = 'noted' | 'discarded';

// A pending node discards ~8,640 samples a day; one summary per interval keeps the admit WARN visible.
const DISCARD_LOG_INTERVAL_MS = 15 * 60 * 1000;

interface DiscardTally {
  count: number;
  lastLoggedAtMs: number;
}

interface CalibratedValues {
  raw: MeasuredValues;
  calibrated: MeasuredValues;
}

interface PersistedRow {
  id: string;
  created_at: string | Date;
}

@Injectable()
export class ReadingsIngestService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReadingsIngestService.name);
  private readonly subscriptions = new Subscription();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly discardTallies = new Map<string, DiscardTally>();

  constructor(
    @InjectRepository(SensorReadingEntity)
    private readonly readings: Repository<SensorReadingEntity>,
    private readonly nodes: NodesService,
    private readonly hardware: HardwareService,
    private readonly clock: Clock,
    private readonly realtime: RealtimeGateway,
    private readonly quietSensors: QuietSensors,
    private readonly calibrationOffsets: CalibrationOffsets,
  ) {}

  onModuleInit(): void {
    this.subscriptions.add(
      this.hardware.samples$.subscribe((sample) =>
        this.enqueue('a sample', sample.nodeId, () => this.ingest(sample)),
      ),
    );
    this.subscriptions.add(
      this.hardware.sensorRefusals$.subscribe((refusal) =>
        this.enqueue('a refusal', refusal.nodeId, () =>
          this.noteRefusal(refusal),
        ),
      ),
    );
  }

  onModuleDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  async ingest(sample: SensorSample): Promise<IngestResult> {
    const resolution = await this.nodes.resolveForSample(sample.nodeId);
    // `=== false`, not `!`: comparing against the literal is what narrows the union.
    if (resolution.accepted === false) {
      this.recordDiscard(sample.nodeId, resolution.reason);
      return 'discarded';
    }

    const raw = readMeasuredValues(sample);
    const calibrated = applyOffsets(
      raw,
      await this.calibrationOffsets.findOffsets(sample),
    );
    const persistedRow = await this.insertUnlessDuplicate(
      sample,
      resolution.node,
      { raw, calibrated },
    );
    if (!persistedRow) {
      this.logger.debug(
        `Duplicate sample from "${sample.nodeId}" seq ${sample.nodeSeq} ignored`,
      );
      return 'duplicate';
    }

    this.publishPersisted(sample, calibrated, persistedRow);
    this.quietSensors.noteReading(
      sample.nodeId,
      sample.sensorId,
      new Date(persistedRow.created_at),
    );
    // Not awaited: ingest must not wait behind hello or status work in the node registry's queue.
    void this.nodes.noteReading(
      resolution.node.id,
      new Date(persistedRow.created_at),
    );
    return 'persisted';
  }

  // Kept apart from readings: a refusal must never refresh a sensor's last reading.
  async noteRefusal(refusal: SensorRefusal): Promise<RefusalResult> {
    const resolution = await this.nodes.resolveForSample(refusal.nodeId);
    if (resolution.accepted === false) {
      this.recordDiscard(refusal.nodeId, resolution.reason);
      return 'discarded';
    }
    this.quietSensors.noteRefusal(
      refusal.nodeId,
      refusal.sensorId,
      refusal.reason,
      this.clock.now(),
    );
    return 'noted';
  }

  private enqueue(
    messageKind: string,
    nodeId: string,
    work: () => Promise<unknown>,
  ): void {
    this.queue = this.queue.then(work).catch((error: unknown) => {
      this.logger.error(
        `Failed to ingest ${messageKind} from "${nodeId}": ${describeError(error)}`,
      );
    });
  }

  // RETURNING is empty on a conflict, which is how a duplicate is spotted without a second query.
  private async insertUnlessDuplicate(
    sample: SensorSample,
    node: NodeEntity,
    { raw, calibrated }: CalibratedValues,
  ): Promise<PersistedRow | undefined> {
    const result = await this.readings
      .createQueryBuilder()
      .insert()
      .values({
        nodeId: node.id,
        bootId: node.bootId,
        sensorId: sample.sensorId,
        temperature: calibrated.temperature,
        humidity: calibrated.humidity,
        co2: calibrated.co2,
        rawTemperature: raw.temperature,
        rawHumidity: raw.humidity,
        rawCo2: raw.co2,
        nodeSeq: sample.nodeSeq === null ? null : String(sample.nodeSeq),
        // Not Postgres's now(): a virtual environment's readings carry its clock, not the host's.
        createdAt: this.clock.now(),
      })
      .orIgnore()
      .returning('*')
      .execute();

    const written: PersistedRow[] = Array.isArray(result.raw) ? result.raw : [];
    return written[0];
  }

  private publishPersisted(
    sample: SensorSample,
    calibrated: MeasuredValues,
    persistedRow: PersistedRow,
  ): void {
    this.realtime.publishReading({
      id: persistedRow.id,
      nodeId: sample.nodeId,
      sensorId: sample.sensorId,
      ...calibrated,
      createdAt: new Date(persistedRow.created_at).toISOString(),
    });
  }

  private recordDiscard(nodeId: string, reason: SampleRejection): void {
    const nowMs = this.clock.now().getTime();
    const tally = this.discardTallies.get(nodeId);

    if (!tally) {
      this.discardTallies.set(nodeId, { count: 0, lastLoggedAtMs: nowMs });
      this.logger.warn(
        `Discarding readings from "${nodeId}" (${reason}) - admit the node to start believing it`,
      );
      return;
    }

    tally.count += 1;
    if (!isSummaryDue(tally, nowMs)) return;
    this.logger.warn(
      `Discarded ${tally.count} further readings from "${nodeId}" (${reason})`,
    );
    tally.count = 0;
    tally.lastLoggedAtMs = nowMs;
  }
}

function readMeasuredValues(sample: SensorSample): MeasuredValues {
  return {
    temperature: sample.temperature,
    humidity: sample.humidity,
    co2: roundCo2(sample.co2),
  };
}

function roundCo2(co2: number | null): number | null {
  return co2 === null ? null : Math.round(co2);
}

function isSummaryDue(tally: DiscardTally, nowMs: number): boolean {
  return nowMs - tally.lastLoggedAtMs >= DISCARD_LOG_INTERVAL_MS;
}

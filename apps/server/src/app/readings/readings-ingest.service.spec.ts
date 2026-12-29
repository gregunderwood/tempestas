import type { QuietSensors } from './quiet-sensors';
import type { MetricOffsets } from '../calibrations/apply-calibration';
import type { CalibrationOffsets } from '../calibrations/calibration-offsets';
import { NEVER } from 'rxjs';
import type { Repository } from 'typeorm';
import { FixedClock } from '../common/clock';
import type {
  HardwareService,
  SensorRefusal,
  SensorSample,
} from '../hardware/hardware.service';
import type { NodesService, SampleResolution } from '../nodes/nodes.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import { ReadingsIngestService } from './readings-ingest.service';
import type { SensorReadingEntity } from './models';

const NOW = new Date('2026-01-10T12:00:00Z');

function sample(overrides: Partial<SensorSample> = {}): SensorSample {
  return {
    nodeId: 'elantris',
    sensorId: 'scd4x-0',
    receivedAt: NOW,
    temperature: 21.5,
    humidity: 55.2,
    co2: 812,
    nodeSeq: 7,
    ...overrides,
  };
}

const PERSISTED_ROW = {
  id: 'reading-uuid',
  created_at: '2026-01-10T12:00:00.000Z',
};

function makeService(
  resolution: SampleResolution,
  insertedRows: unknown[] = [PERSISTED_ROW],
  offsetsBySensor: Record<string, MetricOffsets> = {},
) {
  const execute = vi.fn().mockResolvedValue({ raw: insertedRows });
  const returning = vi.fn(() => ({ execute }));
  const orIgnore = vi.fn(() => ({ returning }));
  const values = vi.fn(() => ({ orIgnore }));
  const insert = vi.fn(() => ({ values }));
  const readings = {
    createQueryBuilder: vi.fn(() => ({ insert })),
  } as unknown as Repository<SensorReadingEntity>;

  const nodes = {
    resolveForSample: vi.fn().mockResolvedValue(resolution),
    noteReading: vi.fn().mockResolvedValue(undefined),
  } as unknown as NodesService;
  const hardware = {
    samples$: NEVER,
    sensorRefusals$: NEVER,
  } as unknown as HardwareService;

  const publishReading = vi.fn();
  const noteSensorReading = vi.fn();
  const noteSensorRefusal = vi.fn();
  const quietSensors = {
    noteReading: noteSensorReading,
    noteRefusal: noteSensorRefusal,
  } as unknown as QuietSensors;
  const realtime = { publishReading } as unknown as RealtimeGateway;
  const findOffsets = vi.fn(
    async (sensor: { nodeId: string; sensorId: string }) =>
      offsetsBySensor[`${sensor.nodeId}/${sensor.sensorId}`] ?? {},
  );
  const calibrationOffsets = {
    findOffsets,
  } as unknown as CalibrationOffsets;

  const service = new ReadingsIngestService(
    readings,
    nodes,
    hardware,
    new FixedClock(NOW),
    realtime,
    quietSensors,
    calibrationOffsets,
  );
  return {
    service,
    values,
    orIgnore,
    insert,
    publishReading,
    nodes,
    noteSensorReading,
    noteSensorRefusal,
    findOffsets,
  };
}

const ADMITTED = {
  accepted: true,
  node: { id: 'node-uuid', bootId: 'boot-7' },
} as unknown as SampleResolution;

describe('ReadingsIngestService', () => {
  it('persists a sample from an admitted node against the node uuid', async () => {
    const { service, values } = makeService(ADMITTED);
    await expect(service.ingest(sample())).resolves.toBe('persisted');

    expect(values).toHaveBeenCalledWith({
      nodeId: 'node-uuid',
      bootId: 'boot-7',
      sensorId: 'scd4x-0',
      temperature: 21.5,
      humidity: 55.2,
      co2: 812,
      rawTemperature: 21.5,
      rawHumidity: 55.2,
      rawCo2: 812,
      // bigint column: a string, or Postgres gets a float for a large seq.
      nodeSeq: '7',
      createdAt: NOW,
    });
  });

  it("stamps a reading with the server's clock, so a virtual environment's readings carry its time", async () => {
    const { service, values } = makeService(ADMITTED);
    await service.ingest(
      sample({ receivedAt: new Date('2020-01-01T00:00:00Z') }),
    );
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ createdAt: NOW }),
    );
  });

  it('discards a sample from a pending node without writing anything', async () => {
    const { service, insert } = makeService({
      accepted: false,
      reason: 'pending',
    });
    await expect(service.ingest(sample())).resolves.toBe('discarded');
    expect(insert).not.toHaveBeenCalled();
  });

  it('discards a sample from a node it has never heard of', async () => {
    const { service, insert } = makeService({
      accepted: false,
      reason: 'unknown-node',
    });
    await expect(service.ingest(sample({ nodeId: 'ghost' }))).resolves.toBe(
      'discarded',
    );
    expect(insert).not.toHaveBeenCalled();
  });

  it('discards a sample from a disabled node', async () => {
    const { service, insert } = makeService({
      accepted: false,
      reason: 'disabled',
    });
    await expect(service.ingest(sample())).resolves.toBe('discarded');
    expect(insert).not.toHaveBeenCalled();
  });

  it('absorbs a QoS-1 duplicate via ON CONFLICT DO NOTHING', async () => {
    const { service, orIgnore } = makeService(ADMITTED, []);
    await expect(service.ingest(sample())).resolves.toBe('duplicate');
    expect(orIgnore).toHaveBeenCalled();
  });

  it('stores an invalid CO2 as null, never as zero', async () => {
    const { service, values } = makeService(ADMITTED);
    await service.ingest(sample({ co2: null }));
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ co2: null }));
  });

  it('rounds CO2 to the integer column rather than letting Postgres refuse it', async () => {
    const { service, values } = makeService(ADMITTED);
    await service.ingest(sample({ co2: 812.6 }));
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ co2: 813 }));
  });
});

describe('a refused probe', () => {
  const refusal: SensorRefusal = {
    nodeId: 'patji',
    sensorId: 'pipes',
    receivedAt: new Date('2020-01-01T00:00:00Z'),
    reason: 'PROBE_MISSING',
  };

  it("keeps the node's reason, stamped with the server's clock", async () => {
    const { service, noteSensorRefusal } = makeService(ADMITTED);
    await expect(service.noteRefusal(refusal)).resolves.toBe('noted');
    expect(noteSensorRefusal).toHaveBeenCalledWith(
      'patji',
      'pipes',
      'PROBE_MISSING',
      NOW,
    );
  });

  // Stale is the point: a reason must never pass for a reading the rules could act on.
  it('stores no reading, sends none to the browser and leaves the sensor quiet', async () => {
    const { service, insert, publishReading, nodes, noteSensorReading } =
      makeService(ADMITTED);
    await service.noteRefusal(refusal);
    expect(insert).not.toHaveBeenCalled();
    expect(publishReading).not.toHaveBeenCalled();
    expect(noteSensorReading).not.toHaveBeenCalled();
    expect(nodes.noteReading).not.toHaveBeenCalled();
  });

  it('is discarded from a node that is not admitted', async () => {
    const { service, noteSensorRefusal } = makeService({
      accepted: false,
      reason: 'pending',
    });
    await expect(service.noteRefusal(refusal)).resolves.toBe('discarded');
    expect(noteSensorRefusal).not.toHaveBeenCalled();
  });
});

// A node's seq restarts at 1 with its agent, so a node-only key would drop samples after a reboot.
describe('dedupe is scoped to the node boot', () => {
  it('writes the boot generation alongside the sequence number', async () => {
    const { service, values } = makeService(ADMITTED);
    await service.ingest(sample({ nodeSeq: 1 }));
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ bootId: 'boot-7', nodeSeq: '1' }),
    );
  });

  it('carries a null boot generation rather than inventing one', async () => {
    const noBoot = {
      accepted: true,
      node: { id: 'node-uuid', bootId: null },
    } as unknown as SampleResolution;
    const { service, values } = makeService(noBoot);
    await service.ingest(sample());
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ bootId: null }),
    );
  });
});

describe('realtime fan-out', () => {
  it('publishes the persisted row, with its server-stamped id and time', async () => {
    const { service, publishReading } = makeService(ADMITTED);
    await service.ingest(sample());

    expect(publishReading).toHaveBeenCalledWith({
      id: 'reading-uuid',
      nodeId: 'elantris',
      sensorId: 'scd4x-0',
      temperature: 21.5,
      humidity: 55.2,
      co2: 812,
      createdAt: '2026-01-10T12:00:00.000Z',
    });
  });

  it('tells the node registry when the node was last heard from', async () => {
    const { service, nodes } = makeService(ADMITTED);
    await service.ingest(sample());
    expect(nodes.noteReading).toHaveBeenCalledWith(
      'node-uuid',
      new Date(PERSISTED_ROW.created_at),
    );
  });

  // The quiet-sensor banner reads this memory every tick instead of querying a day of readings.
  it('remembers when each sensor last reported', async () => {
    const { service, noteSensorReading } = makeService(ADMITTED);
    await service.ingest(sample());
    expect(noteSensorReading).toHaveBeenCalledWith(
      'elantris',
      'scd4x-0',
      new Date(PERSISTED_ROW.created_at),
    );
  });

  it('remembers nothing for a duplicate or a discarded sample', async () => {
    const duplicate = makeService(ADMITTED, []);
    await duplicate.service.ingest(sample());
    const discarded = makeService({
      accepted: false,
      reason: 'pending',
    } as unknown as SampleResolution);
    await discarded.service.ingest(sample());
    expect(duplicate.noteSensorReading).not.toHaveBeenCalled();
    expect(discarded.noteSensorReading).not.toHaveBeenCalled();
  });

  it('persists without waiting for the node registry to catch up', async () => {
    const { service, nodes } = makeService(ADMITTED);
    vi.mocked(nodes.noteReading).mockReturnValue(new Promise(() => undefined));
    await expect(service.ingest(sample())).resolves.toBe('persisted');
  });

  it('tells the node registry nothing about a duplicate', async () => {
    const { service, nodes } = makeService(ADMITTED, []);
    await service.ingest(sample());
    expect(nodes.noteReading).not.toHaveBeenCalled();
  });

  it('publishes nothing for a duplicate', async () => {
    const { service, publishReading } = makeService(ADMITTED, []);
    await service.ingest(sample());
    expect(publishReading).not.toHaveBeenCalled();
  });

  it('publishes nothing for a discarded sample', async () => {
    const { service, publishReading } = makeService({
      accepted: false,
      reason: 'pending',
    });
    await service.ingest(sample());
    expect(publishReading).not.toHaveBeenCalled();
  });
});

// The rules read the stored row, so what is stored is what the heater acts on.
describe('calibration at ingest', () => {
  const CALIBRATED = {
    'elantris/scd4x-0': { temperature: -0.3, humidity: 2, co2: -40 },
  };

  it('stores and publishes raw plus the confirmed offset, keeping the raw values on the row', async () => {
    const { service, values, publishReading } = makeService(
      ADMITTED,
      [PERSISTED_ROW],
      CALIBRATED,
    );
    await service.ingest(sample());

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        temperature: 21.2,
        humidity: 57.2,
        co2: 772,
        rawTemperature: 21.5,
        rawHumidity: 55.2,
        rawCo2: 812,
      }),
    );
    expect(publishReading).toHaveBeenCalledWith(
      expect.objectContaining({ temperature: 21.2, humidity: 57.2, co2: 772 }),
    );
  });

  it('passes a sensor with no calibration through unchanged', async () => {
    const { service, values, publishReading } = makeService(
      ADMITTED,
      [PERSISTED_ROW],
      CALIBRATED,
    );
    await service.ingest(sample({ sensorId: 'pipes' }));

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        temperature: 21.5,
        humidity: 55.2,
        co2: 812,
        rawTemperature: 21.5,
      }),
    );
    expect(publishReading).toHaveBeenCalledWith(
      expect.objectContaining({ temperature: 21.5, humidity: 55.2, co2: 812 }),
    );
  });

  // A null is unknown; an offset that turned it into a number would make a dead CO2 sensor look alive.
  it('keeps a null CO2 and humidity null under an offset', async () => {
    const { service, values, publishReading } = makeService(
      ADMITTED,
      [PERSISTED_ROW],
      CALIBRATED,
    );
    await service.ingest(sample({ co2: null, humidity: null }));

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        humidity: null,
        co2: null,
        rawHumidity: null,
        rawCo2: null,
      }),
    );
    expect(publishReading).toHaveBeenCalledWith(
      expect.objectContaining({ humidity: null, co2: null }),
    );
  });

  it('applies the offset of the node that sent it, not of another node with the same sensor id', async () => {
    const { service, values } = makeService(ADMITTED, [PERSISTED_ROW], {
      'patji/scd4x-0': { temperature: 1 },
    });
    await service.ingest(sample());

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ temperature: 21.5 }),
    );
  });

  it('looks up no offsets for a sample it discards', async () => {
    const discarded = makeService({ accepted: false, reason: 'pending' });
    await discarded.service.ingest(sample());
    expect(discarded.findOffsets).not.toHaveBeenCalled();
  });
});

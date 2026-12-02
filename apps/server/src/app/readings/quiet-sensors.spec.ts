import type { Repository } from 'typeorm';
import type { NodeEntity } from '../nodes/models';
import type { SensorReadingEntity } from './models';
import { QuietSensors } from './quiet-sensors';

const NOW = new Date('2026-12-01T20:00:00Z');
const MINUTE_MILLISECONDS = 60_000;

function minutesAgo(minutes: number): Date {
  return new Date(NOW.getTime() - minutes * MINUTE_MILLISECONDS);
}

interface Setup {
  storedLatest?: { slug: string; sensorId: string; latest: Date }[];
  admitted?: string[];
}

function makeQuietSensors(setup: Setup = {}) {
  const getRawMany = vi.fn(async () => setup.storedLatest ?? []);
  const queryBuilder: Record<string, unknown> = { getRawMany };
  for (const method of [
    'innerJoin',
    'select',
    'addSelect',
    'where',
    'groupBy',
    'addGroupBy',
  ]) {
    queryBuilder[method] = () => queryBuilder;
  }
  const readings = {
    createQueryBuilder: () => queryBuilder,
  } as unknown as Repository<SensorReadingEntity>;
  const nodes = {
    find: async () => (setup.admitted ?? ['patji']).map((slug) => ({ slug })),
  } as unknown as Repository<NodeEntity>;
  return { quietSensors: new QuietSensors(readings, nodes), getRawMany };
}

describe('QuietSensors', () => {
  it('names a sensor silent for over two minutes, with its last reading', async () => {
    const { quietSensors } = makeQuietSensors({
      storedLatest: [
        { slug: 'patji', sensorId: 'pipes', latest: minutesAgo(14) },
        { slug: 'patji', sensorId: 'air-1', latest: minutesAgo(1) },
      ],
    });
    expect(await quietSensors.find(NOW)).toEqual([
      {
        nodeId: 'patji',
        sensorId: 'pipes',
        lastReadingAt: minutesAgo(14).toISOString(),
      },
    ]);
  });

  it('reads the database once, then keeps up from ingest', async () => {
    const { quietSensors, getRawMany } = makeQuietSensors({
      storedLatest: [
        { slug: 'patji', sensorId: 'pipes', latest: minutesAgo(14) },
      ],
    });
    await quietSensors.find(NOW);
    quietSensors.noteReading('patji', 'pipes', minutesAgo(0));

    expect(await quietSensors.find(NOW)).toEqual([]);
    expect(getRawMany).toHaveBeenCalledTimes(1);
  });

  // The seed can finish after ingest has already heard something newer.
  it('never lets an older reading replace a newer one', async () => {
    const { quietSensors } = makeQuietSensors();
    quietSensors.noteReading('patji', 'pipes', minutesAgo(0));
    quietSensors.noteReading('patji', 'pipes', minutesAgo(30));
    expect(await quietSensors.find(NOW)).toEqual([]);
  });

  it('leaves out a node that is not admitted', async () => {
    const { quietSensors } = makeQuietSensors({ admitted: [] });
    quietSensors.noteReading('patji', 'pipes', minutesAgo(14));
    expect(await quietSensors.find(NOW)).toEqual([]);
  });

  it('forgets a sensor silent for over a day', async () => {
    const { quietSensors } = makeQuietSensors();
    quietSensors.noteReading('patji', 'pipes', minutesAgo(25 * 60));
    expect(await quietSensors.find(NOW)).toEqual([]);
  });

  it('tries the database again if the first read failed', async () => {
    const { quietSensors, getRawMany } = makeQuietSensors();
    getRawMany.mockRejectedValueOnce(new Error('db gone'));
    await expect(quietSensors.find(NOW)).rejects.toThrow('db gone');
    await expect(quietSensors.find(NOW)).resolves.toEqual([]);
    expect(getRawMany).toHaveBeenCalledTimes(2);
  });

  describe('with a reason from the node', () => {
    it('says why a quiet sensor is out, while the node keeps saying so', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteReading('patji', 'pipes', minutesAgo(14));
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(0),
      );
      expect(await quietSensors.find(NOW)).toEqual([
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: minutesAgo(14).toISOString(),
          reason: 'PROBE_MISSING',
        },
      ]);
    });

    // The rules read staleness from the last reading, so a reason must leave it where it was.
    it('never makes a refused sensor look fresh', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteReading('patji', 'pipes', minutesAgo(14));
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(0),
      );
      const [pipes] = await quietSensors.find(NOW);
      expect(pipes.lastReadingAt).toBe(minutesAgo(14).toISOString());
    });

    it('forgets the reason once the sensor reads again', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteReading('patji', 'pipes', minutesAgo(14));
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(10),
      );
      quietSensors.noteReading('patji', 'pipes', minutesAgo(5));
      expect(await quietSensors.find(NOW)).toEqual([
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: minutesAgo(5).toISOString(),
        },
      ]);
    });

    it('drops a reason the node stopped giving, as when it goes offline', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteReading('patji', 'pipes', minutesAgo(30));
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(20),
      );
      const [pipes] = await quietSensors.find(NOW);
      expect(pipes.reason).toBeUndefined();
    });

    it('keeps the latest reason, not the last one to arrive', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteReading('patji', 'pipes', minutesAgo(14));
      quietSensors.noteRefusal('patji', 'pipes', 'CRC_FAILED', minutesAgo(0));
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(1),
      );
      const [pipes] = await quietSensors.find(NOW);
      expect(pipes.reason).toBe('CRC_FAILED');
    });

    it('lists a sensor out since boot, with no reading, while the node says why', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(0),
      );
      expect(await quietSensors.find(NOW)).toEqual([
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: null,
          reason: 'PROBE_MISSING',
        },
      ]);
    });

    it('keeps a sensor out for over a day listed while the node says why', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteReading('patji', 'pipes', minutesAgo(3 * 24 * 60));
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(0),
      );
      expect(await quietSensors.find(NOW)).toEqual([
        {
          nodeId: 'patji',
          sensorId: 'pipes',
          lastReadingAt: null,
          reason: 'PROBE_MISSING',
        },
      ]);
    });

    it('forgets a sensor with no reading once the node stops saying why', async () => {
      const { quietSensors } = makeQuietSensors();
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(20),
      );
      expect(await quietSensors.find(NOW)).toEqual([]);
    });

    it('leaves out a refusing sensor on a node that is not admitted', async () => {
      const { quietSensors } = makeQuietSensors({ admitted: [] });
      quietSensors.noteRefusal(
        'patji',
        'pipes',
        'PROBE_MISSING',
        minutesAgo(0),
      );
      expect(await quietSensors.find(NOW)).toEqual([]);
    });
  });
});

import { CalibrationMethod } from '@tempestas/domain';
import { CalibrationOffsets } from './calibration-offsets';
import type { CalibrationStore } from './calibration-store';
import { InMemoryCalibrationStore, SIM_PI } from './calibration-store.fixtures';

const AT = new Date('2026-12-21T12:00:00Z');
const SCD4X = { nodeId: 'sim-pi', sensorId: 'scd4x-0' };

function makeOffsets() {
  const store = new InMemoryCalibrationStore();
  const listCalibrations = vi.spyOn(store, 'listCalibrations');
  const offsets = new CalibrationOffsets(store as unknown as CalibrationStore);
  return { store, offsets, listCalibrations };
}

function calibrate(
  store: InMemoryCalibrationStore,
  metric: 'temperature' | 'co2',
  offset: number | null,
) {
  return store.saveChanges(
    [
      {
        node: SIM_PI,
        sensorId: 'scd4x-0',
        metric,
        newOffset: offset,
        method: CalibrationMethod.ByHand,
      },
    ],
    AT,
  );
}

describe('CalibrationOffsets', () => {
  it('finds every metric offset of a sensor', async () => {
    const { store, offsets } = makeOffsets();
    await calibrate(store, 'temperature', -0.3);
    await calibrate(store, 'co2', 40);

    await expect(offsets.findOffsets(SCD4X)).resolves.toEqual({
      temperature: -0.3,
      co2: 40,
    });
  });

  it('finds none for a sensor with no calibration', async () => {
    const { offsets } = makeOffsets();
    await expect(
      offsets.findOffsets({ nodeId: 'patji', sensorId: 'pipes' }),
    ).resolves.toEqual({});
  });

  it('asks the database once, however many readings arrive', async () => {
    const { offsets, listCalibrations } = makeOffsets();
    await offsets.findOffsets(SCD4X);
    await offsets.findOffsets(SCD4X);
    await offsets.findOffsets({ nodeId: 'patji', sensorId: 'pipes' });

    expect(listCalibrations).toHaveBeenCalledTimes(1);
  });

  it('keeps the offsets it holds until told they changed', async () => {
    const { store, offsets } = makeOffsets();
    await offsets.findOffsets(SCD4X);
    await calibrate(store, 'temperature', -0.3);

    await expect(offsets.findOffsets(SCD4X)).resolves.toEqual({});
    offsets.forget();
    await expect(offsets.findOffsets(SCD4X)).resolves.toEqual({
      temperature: -0.3,
    });
  });

  it('asks again after a failed load rather than keeping the failure', async () => {
    const { offsets, listCalibrations } = makeOffsets();
    listCalibrations.mockRejectedValueOnce(new Error('connection lost'));

    await expect(offsets.findOffsets(SCD4X)).rejects.toThrow('connection lost');
    await expect(offsets.findOffsets(SCD4X)).resolves.toEqual({});
  });
});

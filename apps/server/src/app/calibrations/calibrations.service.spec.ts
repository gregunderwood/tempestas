import {
  ApiErrorCode,
  CalibrationMethod,
  REALTIME_EVENTS,
  type CalibrationProposalRequest,
} from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import type { HardwareService } from '../hardware/hardware.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import type { TimedValue } from './calibration-proposal';
import { CalibrationOffsets } from './calibration-offsets';
import type { CalibrationStore } from './calibration-store';
import {
  InMemoryCalibrationStore,
  PATJI,
  SIM_PI,
} from './calibration-store.fixtures';
import { CalibrationsService } from './calibrations.service';

const NOW = new Date('2026-12-21T12:02:00Z');
const SAMPLE_MILLISECONDS = 10_000;

function samplesEndingNow(value: number, count = 12): TimedValue[] {
  return Array.from({ length: count }, (_unused, index) => ({
    at: new Date(NOW.getTime() - (count - index - 1) * SAMPLE_MILLISECONDS),
    value,
  }));
}

function makeService({ isLeader = true, hasSimPiReported = true } = {}) {
  const store = new InMemoryCalibrationStore();
  if (hasSimPiReported) {
    store.report('sim-pi', 'scd4x-0', samplesEndingNow(21.5));
  }
  store.report('patji', 'pipes', samplesEndingNow(20.9));
  const offsets = new CalibrationOffsets(store as unknown as CalibrationStore);
  const forget = vi.spyOn(offsets, 'forget');
  const publishCalibrationsChanged = vi.fn();
  const service = new CalibrationsService(
    store as unknown as CalibrationStore,
    offsets,
    { isLeader } as HardwareService,
    new FixedClock(NOW),
    { publishCalibrationsChanged } as unknown as RealtimeGateway,
  );
  return { service, store, offsets, forget, publishCalibrationsChanged };
}

const AGAINST_THE_MEAN: CalibrationProposalRequest = {
  metric: 'temperature',
  windowMinutes: 2,
  reference: 'mean',
  sensors: [
    { nodeId: 'sim-pi', sensorId: 'scd4x-0' },
    { nodeId: 'patji', sensorId: 'pipes' },
  ],
};

function expectRefusal(code: ApiErrorCode, status: number) {
  return expect.objectContaining({
    status,
    response: expect.objectContaining({ code }),
  });
}

describe('CalibrationsService', () => {
  describe('proposing offsets', () => {
    it('averages each sensor over the window and proposes its gap to the mean', async () => {
      const { service } = makeService();

      const proposal = await service.propose(AGAINST_THE_MEAN);

      expect(proposal).toEqual(
        expect.objectContaining({
          metric: 'temperature',
          from: '2026-12-21T12:00:00.000Z',
          to: NOW.toISOString(),
          referenceValue: 21.2,
        }),
      );
      expect(
        proposal.sensors.map((sensor) => [
          sensor.sensorId,
          sensor.proposedOffset,
        ]),
      ).toEqual([
        ['scd4x-0', -0.3],
        ['pipes', 0.3],
      ]);
    });

    it('averages only the readings inside the window', async () => {
      const { service, store } = makeService();
      store.report('patji', 'pipes', [
        { at: new Date('2026-12-21T11:00:00Z'), value: 99 },
        ...samplesEndingNow(20.9),
      ]);

      const proposal = await service.propose(AGAINST_THE_MEAN);

      expect(proposal.sensors[1].rawMean).toBe(20.9);
    });

    it('changes nothing', async () => {
      const { service, store, publishCalibrationsChanged } = makeService();
      await service.propose(AGAINST_THE_MEAN);
      expect(store.calibrations.size).toBe(0);
      expect(publishCalibrationsChanged).not.toHaveBeenCalled();
    });

    it('refuses fewer than two sensors with 400', async () => {
      const { service } = makeService();
      await expect(
        service.propose({
          ...AGAINST_THE_MEAN,
          sensors: [AGAINST_THE_MEAN.sensors[0]],
        }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.ValidationFailed, 400));
    });

    it('refuses one sensor listed twice with 400', async () => {
      const { service } = makeService();
      await expect(
        service.propose({
          ...AGAINST_THE_MEAN,
          sensors: [AGAINST_THE_MEAN.sensors[0], AGAINST_THE_MEAN.sensors[0]],
        }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.ValidationFailed, 400));
    });

    it('refuses a reference sensor that is not in the medium with 400', async () => {
      const { service } = makeService();
      await expect(
        service.propose({
          ...AGAINST_THE_MEAN,
          reference: { nodeId: 'patji', sensorId: 'air-1' },
        }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.ValidationFailed, 400));
    });

    it('refuses a reference that is neither the mean nor a sensor with 400', async () => {
      const { service } = makeService();
      await expect(
        service.propose({
          ...AGAINST_THE_MEAN,
          reference: 'median' as 'mean',
        }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.ValidationFailed, 400));
    });

    it('refuses a sensor that never reported with 404', async () => {
      const { service } = makeService();
      await expect(
        service.propose({
          ...AGAINST_THE_MEAN,
          sensors: [
            AGAINST_THE_MEAN.sensors[0],
            { nodeId: 'sim-pi', sensorId: 'no-such-probe' },
          ],
        }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.NotFound, 404));
    });

    it('refuses a node that does not exist with 404', async () => {
      const { service } = makeService();
      await expect(
        service.propose({
          ...AGAINST_THE_MEAN,
          sensors: [
            AGAINST_THE_MEAN.sensors[0],
            { nodeId: 'ghost', sensorId: 'pipes' },
          ],
        }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.NotFound, 404));
    });

    it('refuses a sensor with nothing in the window with 404', async () => {
      const { service, store } = makeService();
      store.report('patji', 'pipes', [
        { at: new Date('2026-12-21T11:00:00Z'), value: 20.9 },
      ]);
      await expect(service.propose(AGAINST_THE_MEAN)).rejects.toEqual(
        expectRefusal(ApiErrorCode.NotFound, 404),
      );
    });
  });

  describe('confirming offsets', () => {
    const CONFIRMED = {
      metric: 'temperature' as const,
      offsets: [
        { nodeId: 'sim-pi', sensorId: 'scd4x-0', offset: -0.3 },
        { nodeId: 'patji', sensorId: 'pipes', offset: 0.3 },
      ],
    };

    it('stores each offset as a same-medium calibration and logs it', async () => {
      const { service, store } = makeService();

      const calibrations = await service.confirm(CONFIRMED);

      expect(calibrations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            nodeId: 'sim-pi',
            sensorId: 'scd4x-0',
            metric: 'temperature',
            offset: -0.3,
            method: CalibrationMethod.SameMedium,
            setAt: NOW.toISOString(),
          }),
        ]),
      );
      expect(store.changes).toEqual([
        expect.objectContaining({
          sensorId: 'scd4x-0',
          oldOffset: null,
          newOffset: -0.3,
        }),
        expect.objectContaining({
          sensorId: 'pipes',
          oldOffset: null,
          newOffset: 0.3,
        }),
      ]);
    });

    it('logs the old offset when one is replaced', async () => {
      const { service, store } = makeService();
      await service.confirm(CONFIRMED);
      await service.confirm({
        metric: 'temperature',
        offsets: [{ nodeId: 'sim-pi', sensorId: 'scd4x-0', offset: -0.25 }],
      });

      expect(store.changes.at(-1)).toEqual(
        expect.objectContaining({ oldOffset: -0.3, newOffset: -0.25 }),
      );
    });

    it("leaves a trusted reference's unchanged offset as it was set, by hand and when", async () => {
      const { service, store, publishCalibrationsChanged } = makeService();
      await service.setByHand(SIM_PI.id, 'scd4x-0', 'temperature', -0.3);
      const setByHandAt = store.calibrations.get('sim-pi/scd4x-0/temperature');
      publishCalibrationsChanged.mockClear();

      await service.confirm(CONFIRMED);

      expect(store.calibrations.get('sim-pi/scd4x-0/temperature')).toEqual(
        setByHandAt,
      );
      expect(store.changes.map((change) => change.sensorId)).toEqual([
        'scd4x-0',
        'pipes',
      ]);
      expect(publishCalibrationsChanged).toHaveBeenCalledWith(
        expect.objectContaining({
          changes: [expect.objectContaining({ sensorId: 'pipes' })],
        }),
      );
    });

    it('rounds an offset to its metric precision', async () => {
      const { service } = makeService();
      const [calibration] = await service.confirm({
        metric: 'temperature',
        offsets: [{ nodeId: 'sim-pi', sensorId: 'scd4x-0', offset: -0.30449 }],
      });
      expect(calibration.offset).toBe(-0.3);
    });

    it('forgets the cached offsets, then announces every calibration and the change', async () => {
      const { service, forget, publishCalibrationsChanged } = makeService();

      await service.confirm(CONFIRMED);

      expect(forget).toHaveBeenCalledTimes(1);
      expect(forget.mock.invocationCallOrder[0]).toBeLessThan(
        publishCalibrationsChanged.mock.invocationCallOrder[0],
      );
      expect(publishCalibrationsChanged).toHaveBeenCalledWith({
        calibrations: expect.arrayContaining([
          expect.objectContaining({ sensorId: 'scd4x-0', offset: -0.3 }),
          expect.objectContaining({ sensorId: 'pipes', offset: 0.3 }),
        ]),
        changes: [
          expect.objectContaining({ sensorId: 'scd4x-0' }),
          expect.objectContaining({ sensorId: 'pipes' }),
        ],
      });
    });

    it('applies the new offset to the very next reading', async () => {
      const { service, offsets } = makeService();
      await expect(
        offsets.findOffsets({ nodeId: 'sim-pi', sensorId: 'scd4x-0' }),
      ).resolves.toEqual({});

      await service.confirm(CONFIRMED);

      await expect(
        offsets.findOffsets({ nodeId: 'sim-pi', sensorId: 'scd4x-0' }),
      ).resolves.toEqual({ temperature: -0.3 });
    });

    // A large offset points to a faulty sensor, and would move when the heater runs by that much.
    it('refuses an offset beyond its limit with 400, storing none of the batch', async () => {
      const { service, store, publishCalibrationsChanged } = makeService();
      await expect(
        service.confirm({
          metric: 'temperature',
          offsets: [
            { nodeId: 'sim-pi', sensorId: 'scd4x-0', offset: -0.3 },
            { nodeId: 'patji', sensorId: 'pipes', offset: 5.01 },
          ],
        }),
      ).rejects.toEqual(
        expectRefusal(ApiErrorCode.CalibrationBeyondLimit, 400),
      );
      expect(store.calibrations.size).toBe(0);
      expect(publishCalibrationsChanged).not.toHaveBeenCalled();
    });

    it('accepts an offset exactly at its limit', async () => {
      const { service } = makeService();
      await expect(
        service.confirm({
          metric: 'co2',
          offsets: [{ nodeId: 'sim-pi', sensorId: 'scd4x-0', offset: -200 }],
        }),
      ).resolves.toHaveLength(1);
    });

    it('refuses an empty confirmation with 400', async () => {
      const { service } = makeService();
      await expect(
        service.confirm({ metric: 'temperature', offsets: [] }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.ValidationFailed, 400));
    });

    it('refuses a sensor that never reported with 404', async () => {
      const { service } = makeService();
      await expect(
        service.confirm({
          metric: 'temperature',
          offsets: [{ nodeId: 'patji', sensorId: 'air-9', offset: 0.1 }],
        }),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.NotFound, 404));
    });

    it('takes a sensor the node declares, though it has not reported yet', async () => {
      const { service } = makeService({ hasSimPiReported: false });

      await expect(
        service.confirm({
          metric: 'temperature',
          offsets: [{ nodeId: 'sim-pi', sensorId: 'scd4x-0', offset: 0.1 }],
        }),
      ).resolves.toHaveLength(1);
    });

    it('refuses on a follower, which writes no policy', async () => {
      const { service } = makeService({ isLeader: false });
      await expect(service.confirm(CONFIRMED)).rejects.toEqual(
        expectRefusal(ApiErrorCode.ControllerIsFollower, 409),
      );
    });
  });

  describe('setting an offset by hand', () => {
    it('writes, stamps and announces nothing when the offset is already stored', async () => {
      const { service, store, forget, publishCalibrationsChanged } =
        makeService();
      await service.setByHand(SIM_PI.id, 'scd4x-0', 'temperature', -0.25);
      forget.mockClear();
      publishCalibrationsChanged.mockClear();

      const calibration = await service.setByHand(
        SIM_PI.id,
        'scd4x-0',
        'temperature',
        -0.25,
      );

      expect(calibration).toEqual(
        expect.objectContaining({ offset: -0.25, setAt: NOW.toISOString() }),
      );
      expect(store.changes).toHaveLength(1);
      expect(forget).not.toHaveBeenCalled();
      expect(publishCalibrationsChanged).not.toHaveBeenCalled();
    });

    it('stores it as by-hand and announces it', async () => {
      const { service, publishCalibrationsChanged } = makeService();

      const calibration = await service.setByHand(
        SIM_PI.id,
        'scd4x-0',
        'temperature',
        -0.25,
      );

      expect(calibration).toEqual(
        expect.objectContaining({
          offset: -0.25,
          method: CalibrationMethod.ByHand,
        }),
      );
      expect(publishCalibrationsChanged).toHaveBeenCalledTimes(1);
    });

    it('refuses an offset beyond its limit with 400', async () => {
      const { service } = makeService();
      await expect(
        service.setByHand(SIM_PI.id, 'scd4x-0', 'humidity', -15.5),
      ).rejects.toEqual(
        expectRefusal(ApiErrorCode.CalibrationBeyondLimit, 400),
      );
    });

    it('refuses a metric that is not one with 400', async () => {
      const { service } = makeService();
      await expect(
        service.setByHand(SIM_PI.id, 'scd4x-0', 'pressure', 1),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.ValidationFailed, 400));
    });

    it('refuses a node that does not exist with 404', async () => {
      const { service } = makeService();
      await expect(
        service.setByHand(
          '00000000-0000-4000-8000-00000000ffff',
          'scd4x-0',
          'temperature',
          1,
        ),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.NotFound, 404));
    });
  });

  describe('clearing an offset', () => {
    it('removes it, logs the clear and announces it', async () => {
      const { service, store, publishCalibrationsChanged } = makeService();
      await service.setByHand(PATJI.id, 'pipes', 'temperature', 0.3);

      await service.clear(PATJI.id, 'pipes', 'temperature');

      expect(store.calibrations.size).toBe(0);
      expect(store.changes.at(-1)).toEqual(
        expect.objectContaining({ oldOffset: 0.3, newOffset: null }),
      );
      expect(publishCalibrationsChanged).toHaveBeenLastCalledWith({
        calibrations: [],
        changes: [expect.objectContaining({ newOffset: null })],
      });
    });

    it('refuses with 404 when there is none, announcing nothing', async () => {
      const { service, publishCalibrationsChanged } = makeService();
      await expect(
        service.clear(PATJI.id, 'pipes', 'temperature'),
      ).rejects.toEqual(expectRefusal(ApiErrorCode.NotFound, 404));
      expect(publishCalibrationsChanged).not.toHaveBeenCalled();
    });
  });

  it('lists the newest changes first', async () => {
    const { service } = makeService();
    await service.setByHand(PATJI.id, 'pipes', 'temperature', 0.3);
    await service.clear(PATJI.id, 'pipes', 'temperature');

    const changes = await service.listRecentChanges();

    expect(changes.map((change) => change.newOffset)).toEqual([null, 0.3]);
  });

  it('names its event as the realtime contract does', () => {
    expect(REALTIME_EVENTS.calibrationChanged).toBe('calibration:changed');
  });
});

import { CalibrationMethod, type SensorCalibration } from '@tempestas/domain';
import { chooseNewerCalibrations } from './live-calibrations';

function calibration(offset: number): SensorCalibration {
  return {
    nodeId: 'sim-pi',
    sensorId: 'scd4x-0',
    metric: 'temperature',
    offset,
    method: CalibrationMethod.ByHand,
    setAt: '2026-12-21T12:00:00.000Z',
  };
}

describe('chooseNewerCalibrations', () => {
  const fetched = { payload: [calibration(-0.3)], requestedAt: 1_000 };

  it('takes a push received after the request was sent', () => {
    const pushed = { calibrations: [], changes: [], receivedAt: 1_000 };
    expect(chooseNewerCalibrations(fetched, pushed)).toEqual([]);
  });

  it('keeps the fetch over a push from before it was asked for', () => {
    const pushed = {
      calibrations: [calibration(0.5)],
      changes: [],
      receivedAt: 999,
    };
    expect(chooseNewerCalibrations(fetched, pushed)).toEqual([
      calibration(-0.3),
    ]);
  });

  it('takes a push before any fetch has answered', () => {
    const pushed = {
      calibrations: [calibration(0.5)],
      changes: [],
      receivedAt: 1,
    };
    expect(chooseNewerCalibrations(null, pushed)).toEqual([calibration(0.5)]);
    expect(chooseNewerCalibrations(null, null)).toEqual([]);
  });
});

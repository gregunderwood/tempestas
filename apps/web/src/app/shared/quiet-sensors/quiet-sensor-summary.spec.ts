import type { StaleControl, SystemStatus } from '@tempestas/domain';
import { summarizeQuietSensors } from './quiet-sensor-summary';

function statusOf(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    at: '2026-12-01T19:50:00.000Z',
    sensorStale: false,
    staleRoles: [],
    quietSensors: [],
    staleControls: [],
    nodesOnline: 3,
    nodesTotal: 3,
    nodesPending: 0,
    isLeading: true,
    lastEvaluationAt: '2026-12-01T19:50:00.000Z',
    sentAt: '2026-12-01T19:50:00.000Z',
    ...overrides,
  };
}

function control(overrides: Partial<StaleControl> = {}): StaleControl {
  return {
    zoneSlug: 'pumphouse',
    zoneName: 'Pumphouse',
    role: 'heater' as never,
    desired: 'on',
    devices: [{ deviceId: 'heater-1', deviceName: 'Heater' }],
    ...overrides,
  };
}

const PIPES_QUIET = {
  nodeId: 'patji',
  sensorId: 'pipes',
  lastReadingAt: '2026-12-01T19:36:32.000Z',
};

describe('summarizeQuietSensors', () => {
  it('says nothing while every sensor reports', () => {
    expect(summarizeQuietSensors(statusOf())).toBeNull();
    expect(summarizeQuietSensors(null)).toBeNull();
  });

  it('says how long each sensor has been quiet, in whole minutes', () => {
    const summary = summarizeQuietSensors(
      statusOf({ quietSensors: [PIPES_QUIET] }),
    );
    expect(summary?.quietSensors[0]).toMatchObject({
      key: 'patji/pipes',
      quietFor: '13 min',
    });
  });

  it('says what each device is doing, by zone', () => {
    const summary = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        quietSensors: [PIPES_QUIET],
        staleControls: [
          control(),
          control({
            role: 'heat_tape' as never,
            devices: [{ deviceId: 'tape-1', deviceName: 'Heat tape' }],
          }),
          control({
            zoneSlug: 'greenhouse',
            zoneName: 'Greenhouse',
            desired: 'noop',
            devices: [{ deviceId: 'burner', deviceName: 'CO2 burner' }],
          }),
        ],
      }),
    );
    expect(summary?.staleZones).toEqual([
      {
        zoneSlug: 'pumphouse',
        zoneName: 'Pumphouse',
        actions: ['Heater turned ON', 'Heat tape turned ON'],
      },
      {
        zoneSlug: 'greenhouse',
        zoneName: 'Greenhouse',
        actions: ['CO2 burner held as it was'],
      },
    ]);
    expect(summary?.headline).toBe(
      '1 sensor quiet · Pumphouse: Heater turned ON, Heat tape turned ON · Greenhouse: CO2 burner held as it was',
    );
  });

  it('keeps its signature while only the time moves on', () => {
    const earlier = summarizeQuietSensors(
      statusOf({ quietSensors: [PIPES_QUIET] }),
    );
    const later = summarizeQuietSensors(
      statusOf({ at: '2026-12-01T20:30:00.000Z', quietSensors: [PIPES_QUIET] }),
    );
    expect(later?.signature).toBe(earlier?.signature);
  });

  it('changes its signature when a device starts doing something else', () => {
    const holding = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        staleControls: [control({ desired: 'noop' })],
      }),
    );
    const turnedOn = summarizeQuietSensors(
      statusOf({ sensorStale: true, staleControls: [control()] }),
    );
    expect(turnedOn?.signature).not.toBe(holding?.signature);
  });
});

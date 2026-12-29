import type { StaleControl, SystemStatus } from '@tempestas/domain';
import { summarizeQuietSensors } from './quiet-sensor-summary';

function statusOf(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    at: '2026-12-01T19:50:00.000Z',
    sensorStale: false,
    staleRoles: [],
    rolesWithNoSensor: [],
    quietSensors: [],
    staleControls: [],
    stuckOnControls: [],
    noProgressControls: [],
    nodesOnline: 3,
    nodesTotal: 3,
    nodesPending: 0,
    isLeading: true,
    lastEvaluationAt: '2026-12-01T19:50:00.000Z',
    release: null,
    sentAt: '2026-12-01T19:50:00.000Z',
    ...overrides,
  };
}

function control(overrides: Partial<StaleControl> = {}): StaleControl {
  return {
    zoneSlug: 'pumphouse',
    zoneName: 'Pumphouse',
    role: 'heater' as never,
    cause: 'sensors-quiet',
    desired: 'on',
    devices: [
      { deviceId: 'heater-1', deviceName: 'Heater', outcome: 'applied' },
    ],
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

  it('says why a sensor is quiet, in words, when its node says so', () => {
    const summary = summarizeQuietSensors(
      statusOf({ quietSensors: [{ ...PIPES_QUIET, reason: 'PROBE_MISSING' }] }),
    );
    expect(summary?.quietSensors[0].reason).toBe(
      'not found on the 1-wire bus: check its wiring',
    );
  });

  it('lists a sensor with no reading in the last day, with its reason', () => {
    const summary = summarizeQuietSensors(
      statusOf({
        quietSensors: [
          { ...PIPES_QUIET, lastReadingAt: null, reason: 'PROBE_MISSING' },
        ],
      }),
    );
    expect(summary?.quietSensors[0]).toMatchObject({
      key: 'patji/pipes',
      lastReadingAt: null,
      quietFor: null,
      reason: 'not found on the 1-wire bus: check its wiring',
    });
  });

  it('gives no reason when the node has given none', () => {
    const summary = summarizeQuietSensors(
      statusOf({ quietSensors: [PIPES_QUIET] }),
    );
    expect(summary?.quietSensors[0].reason).toBeNull();
  });

  it('changes its signature when the node says why the sensor is out', () => {
    const silent = summarizeQuietSensors(
      statusOf({ quietSensors: [PIPES_QUIET] }),
    );
    const explained = summarizeQuietSensors(
      statusOf({ quietSensors: [{ ...PIPES_QUIET, reason: 'PROBE_MISSING' }] }),
    );
    expect(explained?.signature).not.toBe(silent?.signature);
  });

  // A rate refusal carries its rate; the banner must not reopen for a number.
  it('keeps its signature while only the numbers in a reason change', () => {
    const withReason = (reason: string) =>
      summarizeQuietSensors(
        statusOf({ quietSensors: [{ ...PIPES_QUIET, reason }] }),
      )?.signature;
    expect(withReason('RATE_IMPLAUSIBLE (40 C/min > 10)')).toBe(
      withReason('RATE_IMPLAUSIBLE (55 C/min > 10)'),
    );
  });

  it('keeps its signature while a sensor flips between two reasons', () => {
    const withReason = (reason: string) =>
      summarizeQuietSensors(
        statusOf({ quietSensors: [{ ...PIPES_QUIET, reason }] }),
      )?.signature;
    expect(withReason('CRC_FAILED')).toBe(withReason('READ_FAILED'));
  });

  it('changes its signature once a sensor has had no reading for a day', () => {
    const quietForHours = summarizeQuietSensors(
      statusOf({ quietSensors: [{ ...PIPES_QUIET, reason: 'PROBE_MISSING' }] }),
    );
    const quietForADay = summarizeQuietSensors(
      statusOf({
        at: '2026-12-02T20:00:00.000Z',
        quietSensors: [
          { ...PIPES_QUIET, lastReadingAt: null, reason: 'PROBE_MISSING' },
        ],
      }),
    );
    expect(quietForADay?.signature).not.toBe(quietForHours?.signature);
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
            devices: [
              {
                deviceId: 'tape-1',
                deviceName: 'Heat tape',
                outcome: 'applied',
              },
            ],
          }),
          control({
            zoneSlug: 'greenhouse',
            zoneName: 'Greenhouse',
            desired: 'noop',
            devices: [
              { deviceId: 'burner', deviceName: 'CO2 burner', outcome: null },
            ],
          }),
        ],
      }),
    );
    expect(summary?.headline).toBe(
      '1 sensor quiet · Pumphouse: Heater turned ON, Heat tape turned ON · Greenhouse: CO2 burner held as it was',
    );
  });

  // All of a node's probes going quiet often means its relays cannot be reached either.
  it('says when a device could not be driven, rather than claiming it was', () => {
    const summary = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        staleControls: [
          control({
            devices: [
              { deviceId: 'heater-1', deviceName: 'Heater', outcome: 'failed' },
            ],
          }),
          control({
            role: 'heat_tape' as never,
            devices: [
              {
                deviceId: 'tape-1',
                deviceName: 'Heat tape',
                outcome: 'rules-disabled',
              },
            ],
          }),
        ],
      }),
    );
    expect(summary?.headline).toBe(
      'Sensors have gone quiet · Pumphouse: Heater could not be turned ON, Heat tape under manual control, not turned ON',
    );
  });

  it('names the stale roles when no device is affected, rather than naming nothing', () => {
    const summary = summarizeQuietSensors(
      statusOf({ sensorStale: true, staleRoles: ['heater'] as never }),
    );
    expect(summary?.headline).toBe('Sensors have gone quiet · stale: heater');
    expect(summary?.hasRulesStillCovered).toBe(false);
  });

  it('names the zone with no sensor for its heater and what the heater is doing', () => {
    const summary = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        rolesWithNoSensor: ['heater'] as never,
        staleControls: [
          control({
            cause: 'no-sensor',
            devices: [
              {
                deviceId: 'heater-1',
                deviceName: 'Pumphouse heater',
                outcome: 'applied',
              },
            ],
          }),
        ],
      }),
    );
    expect(summary?.headline).toBe(
      'No sensor for heater in Pumphouse: Pumphouse heater turned ON',
    );
    expect(summary?.hasRulesStillCovered).toBe(false);
  });

  it('keeps a quiet zone and a zone with no sensor apart', () => {
    const summary = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        staleRoles: ['co2_generator'] as never,
        rolesWithNoSensor: ['heater'] as never,
        quietSensors: [PIPES_QUIET],
        staleControls: [
          control({
            zoneSlug: 'greenhouse',
            zoneName: 'Greenhouse',
            role: 'co2_generator' as never,
            desired: 'noop',
            devices: [
              { deviceId: 'burner', deviceName: 'CO2 burner', outcome: null },
            ],
          }),
          control({ cause: 'no-sensor' }),
        ],
      }),
    );
    expect(summary?.headline).toBe(
      '1 sensor quiet · Greenhouse: CO2 burner held as it was · No sensor for heater in Pumphouse: Heater turned ON',
    );
  });

  it('names the roles with no sensor when no device is affected', () => {
    const summary = summarizeQuietSensors(
      statusOf({ sensorStale: true, rolesWithNoSensor: ['heater'] as never }),
    );
    expect(summary?.headline).toBe('no sensor for: heater');
  });

  it('changes its signature when a zone loses its last sensor', () => {
    const quiet = summarizeQuietSensors(
      statusOf({ sensorStale: true, staleRoles: ['heater'] as never }),
    );
    const alsoMissing = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        staleRoles: ['heater'] as never,
        rolesWithNoSensor: ['heat_tape'] as never,
      }),
    );
    expect(alsoMissing?.signature).not.toBe(quiet?.signature);
  });

  it('says the rules are still covered only when no role is stale', () => {
    expect(
      summarizeQuietSensors(statusOf({ quietSensors: [PIPES_QUIET] }))
        ?.hasRulesStillCovered,
    ).toBe(true);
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

  it('changes its signature when the same sensor goes quiet again after reporting', () => {
    const firstOutage = summarizeQuietSensors(
      statusOf({ quietSensors: [PIPES_QUIET] }),
    );
    const secondOutage = summarizeQuietSensors(
      statusOf({
        quietSensors: [
          { ...PIPES_QUIET, lastReadingAt: '2026-12-01T21:00:00.000Z' },
        ],
      }),
    );
    expect(secondOutage?.signature).not.toBe(firstOutage?.signature);
  });

  it('changes its signature when a device fails where it had worked', () => {
    const applied = summarizeQuietSensors(
      statusOf({ sensorStale: true, staleControls: [control()] }),
    );
    const failed = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        staleControls: [
          control({
            devices: [
              { deviceId: 'heater-1', deviceName: 'Heater', outcome: 'failed' },
            ],
          }),
        ],
      }),
    );
    expect(failed?.signature).not.toBe(applied?.signature);
  });

  // The first tick reports applied, every later one already-in-state; both read "turned ON".
  it('keeps its signature when only the dispatch bookkeeping changes', () => {
    const firstTick = summarizeQuietSensors(
      statusOf({ sensorStale: true, staleControls: [control()] }),
    );
    const laterTick = summarizeQuietSensors(
      statusOf({
        sensorStale: true,
        staleControls: [
          control({
            devices: [
              {
                deviceId: 'heater-1',
                deviceName: 'Heater',
                outcome: 'already-in-state',
              },
            ],
          }),
        ],
      }),
    );
    expect(laterTick?.signature).toBe(firstTick?.signature);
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

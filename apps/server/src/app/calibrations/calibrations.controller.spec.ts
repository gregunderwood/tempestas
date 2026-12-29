import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ApiErrorCode } from '@tempestas/domain';
import { API_PREFIX } from '../common/api-prefix';
import { FixedClock } from '../common/clock';
import type { HardwareService } from '../hardware/hardware.service';
import type { RealtimeGateway } from '../realtime/realtime.gateway';
import type { TimedValue } from './calibration-proposal';
import { CalibrationOffsets } from './calibration-offsets';
import type { CalibrationStore } from './calibration-store';
import { InMemoryCalibrationStore, SIM_PI } from './calibration-store.fixtures';
import { CalibrationsController } from './calibrations.controller';
import { CalibrationsService } from './calibrations.service';

const NOW = new Date('2026-12-21T12:02:00Z');
const SIM_ESP32 = {
  id: '00000000-0000-4000-8000-0000000000a3',
  slug: 'sim-esp32',
  capabilities: { contractVersion: 1 as const, sensors: [], hasRtc: false },
};

function samplesEndingNow(value: number): TimedValue[] {
  return Array.from({ length: 12 }, (_unused, index) => ({
    at: new Date(NOW.getTime() - (11 - index) * 10_000),
    value,
  }));
}

const BOTH_SENSORS = [
  { nodeId: 'sim-pi', sensorId: 'scd4x-0' },
  { nodeId: 'sim-esp32', sensorId: 'scd4x-1' },
];

// Over real HTTP, so each status is the one a browser gets; the DTOs' own checks are in dto/.
describe('CalibrationsController', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const store = new InMemoryCalibrationStore([SIM_PI, SIM_ESP32]);
    store.report('sim-pi', 'scd4x-0', samplesEndingNow(21.5));
    store.report('sim-esp32', 'scd4x-1', samplesEndingNow(20.9));
    const calibrationStore = store as unknown as CalibrationStore;
    const service = new CalibrationsService(
      calibrationStore,
      new CalibrationOffsets(calibrationStore),
      { isLeader: true } as HardwareService,
      new FixedClock(NOW),
      { publishCalibrationsChanged: vi.fn() } as unknown as RealtimeGateway,
    );
    const testingModule = await Test.createTestingModule({
      controllers: [CalibrationsController],
      providers: [{ provide: CalibrationsService, useValue: service }],
    }).compile();
    app = testingModule.createNestApplication({ logger: false });
    app.setGlobalPrefix(API_PREFIX);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/${API_PREFIX}`;
  });

  afterAll(() => app.close());

  function send(method: string, path: string, body?: unknown) {
    return fetch(`${baseUrl}/${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const handPath = `nodes/${SIM_PI.id}/calibrations/scd4x-0/temperature`;

  it('proposes offsets against the mean with 200', async () => {
    const response = await send('POST', 'calibrations/proposals', {
      metric: 'temperature',
      windowMinutes: 2,
      reference: 'mean',
      sensors: BOTH_SENSORS,
    });
    expect(response.status).toBe(200);
    const proposal = await response.json();
    expect(
      proposal.sensors.map(
        (sensor: { proposedOffset: number }) => sensor.proposedOffset,
      ),
    ).toEqual([-0.3, 0.3]);
  });

  it('refuses a proposal with one sensor with 400', async () => {
    const response = await send('POST', 'calibrations/proposals', {
      metric: 'temperature',
      windowMinutes: 2,
      reference: 'mean',
      sensors: [BOTH_SENSORS[0]],
    });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe(ApiErrorCode.ValidationFailed);
  });

  it('refuses a proposal naming a sensor that never reported with 404', async () => {
    const response = await send('POST', 'calibrations/proposals', {
      metric: 'temperature',
      windowMinutes: 2,
      reference: 'mean',
      sensors: [
        BOTH_SENSORS[0],
        { nodeId: 'sim-pi', sensorId: 'no-such-probe' },
      ],
    });
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe(ApiErrorCode.NotFound);
  });

  it('confirms offsets with 200 and lists them', async () => {
    const response = await send('PUT', 'calibrations', {
      metric: 'temperature',
      offsets: [
        { ...BOTH_SENSORS[0], offset: -0.3 },
        { ...BOTH_SENSORS[1], offset: 0.3 },
      ],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveLength(2);

    const listed = await (await send('GET', 'calibrations')).json();
    expect(listed).toHaveLength(2);
  });

  it('refuses an offset beyond its limit with 400 and says why', async () => {
    const response = await send('PUT', 'calibrations', {
      metric: 'temperature',
      offsets: [{ ...BOTH_SENSORS[0], offset: 12 }],
    });
    expect(response.status).toBe(400);
    const refusal = await response.json();
    expect(refusal.code).toBe(ApiErrorCode.CalibrationBeyondLimit);
    expect(refusal.message).toContain('5 °C limit');
  });

  it('refuses a metric that is not one with 400', async () => {
    const response = await send('PUT', 'calibrations', {
      metric: 'pressure',
      offsets: [{ ...BOTH_SENSORS[0], offset: 1 }],
    });
    expect(response.status).toBe(400);
  });

  it('sets one offset by hand with 200', async () => {
    const response = await send('PUT', handPath, { offset: -0.25 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      expect.objectContaining({ offset: -0.25, method: 'by-hand' }),
    );
  });

  it('refuses a node id that is not a uuid with 400', async () => {
    const response = await send(
      'PUT',
      'nodes/sim-pi/calibrations/scd4x-0/temperature',
      { offset: 0.1 },
    );
    expect(response.status).toBe(400);
  });

  it('clears one offset with 204, then answers 404 when none is left', async () => {
    expect((await send('DELETE', handPath)).status).toBe(204);

    const again = await send('DELETE', handPath);
    expect(again.status).toBe(404);
    expect((await again.json()).code).toBe(ApiErrorCode.NotFound);
  });

  it('lists the changes, newest first', async () => {
    const changes = await (await send('GET', 'calibrations/changes')).json();
    expect(changes[0]).toEqual(
      expect.objectContaining({ oldOffset: -0.25, newOffset: null }),
    );
  });
});

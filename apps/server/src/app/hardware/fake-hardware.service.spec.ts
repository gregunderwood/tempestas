import { firstValueFrom, toArray, take } from 'rxjs';
import { AgentApp, ApiErrorCode, UpdateState } from '@tempestas/domain';
import { FixedClock } from '../common/clock';
import {
  DEFAULT_FAKE_NODES,
  DEFAULT_STARTING_CLIMATE,
  FakeHardwareService,
} from './fake-hardware.service';
import type {
  NodeConfigResultReport,
  NodeHello,
  SensorSample,
} from './hardware.service';

// elantris's own wiring: BCM 5 is the CO2 generator. Active-LOW, so 0 is on.
const BURNER = { pin: 5, level: 0 as const };
const FAN = { pin: 6, level: 0 as const };
const TICK_MS = 10_000;
// Past the warm-up, so a gain measures steady output against leakage.
const WARMED_UP_BURNER_MINUTES = 10;

describe('FakeHardwareService', () => {
  let hardware: FakeHardwareService;

  beforeEach(() => {
    hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
  });

  afterEach(() => hardware.onModuleDestroy());

  it('emits one sample per sensor-bearing node on each tick', async () => {
    const collected = firstValueFrom(
      hardware.samples$.pipe(take(2), toArray()),
    );
    hardware.tick();
    const samples = await collected;
    expect(samples.map((sample) => sample.nodeId).sort()).toEqual([
      'sim-esp32',
      'sim-pi',
    ]);
  });

  it('rejects a pin the node does not expose, as a real node would', async () => {
    await expect(hardware.setPin('sim-esp32', BURNER)).rejects.toThrow(
      /does not expose pin/,
    );
  });

  // The shape that made a single CO2 threshold chatter on the real greenhouse.
  it('gains CO2 far more slowly near the setpoint than at baseline', async () => {
    const atBaseline = await gainOverTicks(600, 5);
    const nearSetpoint = await gainOverTicks(1450, 5);

    expect(atBaseline).toBeGreaterThan(0);
    // The shape is the point, not a fitted ratio; see docs/Architecture.md.
    expect(nearSetpoint).toBeLessThan(atBaseline * 0.8);
  });

  // On the real burner CO2 kept falling for over two minutes after ignition.
  it('ramps its output in rather than producing at full rate immediately', async () => {
    await hardware.setPin('sim-pi', BURNER);
    const first = await sampleAfterTicks(hardware, 1);
    const second = await sampleAfterTicks(hardware, 1);
    const third = await sampleAfterTicks(hardware, 1);
    expect(co2Of(second) - co2Of(first)).toBeLessThan(
      co2Of(third) - co2Of(second),
    );
  });

  it('rejects an unknown node', async () => {
    await expect(hardware.setPin('nope', BURNER)).rejects.toThrow(
      /Unknown simulated agent/,
    );
  });

  // The closed loop the rules engine depends on.
  it('raises CO2 while the burner is energised', async () => {
    const before = await sampleAfterTicks(hardware, 1);
    await hardware.setPin('sim-pi', BURNER);
    const after = await sampleAfterTicks(hardware, 5);
    expect(co2Of(after)).toBeGreaterThan(co2Of(before));
  });

  it('lowers CO2 while the fan runs and the burner is off', async () => {
    await hardware.setPin('sim-pi', BURNER);
    const peak = await sampleAfterTicks(hardware, 5);
    await hardware.setPin('sim-pi', { pin: 5, level: 1 }); // burner off
    await hardware.setPin('sim-pi', FAN);
    const after = await sampleAfterTicks(hardware, 5);
    expect(co2Of(after)).toBeLessThan(co2Of(peak));
  });

  it('raises temperature while the burner runs, since it doubles as the heater', async () => {
    const before = await sampleAfterTicks(hardware, 1);
    await hardware.setPin('sim-pi', BURNER);
    const after = await sampleAfterTicks(hardware, 10);
    expect(after.temperature).toBeGreaterThan(before.temperature);
  });

  it('reads one climate through each sensor with its own fixed bias, for a calibration to correct', async () => {
    const collected = firstValueFrom(
      hardware.samples$.pipe(take(2), toArray()),
    );
    hardware.tick();
    const [piSample, esp32Sample] = await collected;
    expect(piSample.temperature - esp32Sample.temperature).toBeCloseTo(0.6, 5);
    expect(piSample.co2).toBe(esp32Sample.co2);
    expect(piSample.humidity).toBe(esp32Sample.humidity);
  });

  it('reads the climate unbiased for a sensor given no bias', async () => {
    const unbiased = new FakeHardwareService(
      [
        { nodeId: 'plain-a', pins: [], sensorId: 'probe-a' },
        { nodeId: 'plain-b', pins: [], sensorId: 'probe-b' },
      ],
      60_000,
    );
    const collected = firstValueFrom(
      unbiased.samples$.pipe(take(2), toArray()),
    );
    unbiased.tick();
    const [first, second] = await collected;
    expect(first.temperature).toBe(second.temperature);
  });

  it('increments nodeSeq per node so QoS-1 duplicates can be detected', async () => {
    const first = await sampleAfterTicks(hardware, 1);
    const second = await sampleAfterTicks(hardware, 1);
    expect(second.nodeSeq).toBe(nodeSeqOf(first) + 1);
  });
});

/** Ticks `ticks` times and resolves with the final `sim-pi` sample. */
async function sampleAfterTicks(
  hardware: FakeHardwareService,
  ticks: number,
): Promise<SensorSample> {
  let last: SensorSample | undefined;
  const subscription = hardware.samples$.subscribe((sample) => {
    if (sample.nodeId === 'sim-pi') last = sample;
  });
  for (let tick = 0; tick < ticks; tick++) hardware.tick();
  subscription.unsubscribe();
  if (!last) throw new Error(`sim-pi emitted no sample in ${ticks} ticks`);
  return last;
}

function co2Of(sample: SensorSample): number {
  if (sample.co2 === null) throw new Error('the simulated sensor had no CO2');
  return sample.co2;
}

function nodeSeqOf(sample: SensorSample): number {
  if (sample.nodeSeq === null) throw new Error('the sample had no nodeSeq');
  return sample.nodeSeq;
}

describe('FakeHardwareService time', () => {
  const WORLD_TIME = new Date('2026-03-08T09:30:00Z');

  it("stamps what it reports with its environment's time, not the host's", async () => {
    const hardware = new FakeHardwareService(
      DEFAULT_FAKE_NODES,
      TICK_MS,
      DEFAULT_STARTING_CLIMATE,
      new FixedClock(WORLD_TIME),
    );
    const availabilities: Date[] = [];
    const reports: Date[] = [];
    hardware.availability$.subscribe((availability) =>
      availabilities.push(availability.at),
    );
    hardware.pinStates$.subscribe((report) => reports.push(report.observedAt));
    const sample = firstValueFrom(hardware.samples$);
    hardware.start();
    hardware.tick();
    await hardware.setPin('sim-pi', BURNER);
    hardware.onModuleDestroy();

    expect((await sample).receivedAt).toEqual(WORLD_TIME);
    expect(availabilities).toEqual(DEFAULT_FAKE_NODES.map(() => WORLD_TIME));
    expect(reports).toEqual([WORLD_TIME]);
  });
});

// An ordinary condition in local dev must not reach the client as an opaque 500.
describe('FakeHardwareService failure codes', () => {
  it('reports an unknown node as unreachable hardware, with a typed code', async () => {
    const hardware = new FakeHardwareService();
    await expect(hardware.setPin('nope', BURNER)).rejects.toMatchObject({
      code: ApiErrorCode.HardwareUnreachable,
    });
  });

  it('reports a pin the node does not expose with its own code', async () => {
    const hardware = new FakeHardwareService();
    await expect(hardware.setPin('sim-esp32', BURNER)).rejects.toMatchObject({
      code: ApiErrorCode.PinNotAvailable,
    });
  });
});

/** Net CO2 gained over `ticks` with a warmed-up burner running, from a given start. */
async function gainOverTicks(startCo2: number, ticks: number): Promise<number> {
  const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS, {
    co2Ppm: startCo2,
    burnerMinutes: WARMED_UP_BURNER_MINUTES,
  });
  await hardware.setPin('sim-pi', BURNER);
  const before = await sampleAfterTicks(hardware, 1);
  const after = await sampleAfterTicks(hardware, ticks);
  hardware.onModuleDestroy();
  return co2Of(after) - co2Of(before);
}

describe('FakeHardwareService updates', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('plays an update through to healthy, restarting on the new version', async () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const states: UpdateState[] = [];
    const hellos: NodeHello[] = [];
    hardware.updateStatuses$.subscribe((status) => states.push(status.state));
    hardware.hello$.subscribe((hello) => hellos.push(hello));

    await hardware.sendUpdate('sim-pi', {
      id: 'update-1',
      app: AgentApp.Linux,
      version: '1.2.1',
      manifestUrl: 'http://localhost/manifest.json',
      manifestSha256: 'c'.repeat(64),
    });
    await vi.runAllTimersAsync();

    expect(states).toEqual([
      UpdateState.Downloading,
      UpdateState.Verifying,
      UpdateState.Installing,
      UpdateState.Restarting,
      UpdateState.Healthy,
    ]);
    expect(hellos.map((hello) => hello.agentVersion)).toEqual(['1.2.1']);
    hardware.onModuleDestroy();
  });
});

describe('FakeHardwareService node configuration', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const ORDER = {
    id: 'config-1',
    revision: 3,
    sensor: { kind: 'scd4x' as const },
    lines: [{ pin: 6, failsafe: 1 as const }],
    deadManS: 600,
    boardSettings: null,
  };

  it('accepts a configuration and restarts into it, claiming only its lines', async () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const results: NodeConfigResultReport[] = [];
    const hellos: NodeHello[] = [];
    hardware.nodeConfigResults$.subscribe((result) => results.push(result));
    hardware.hello$.subscribe((hello) => hellos.push(hello));

    await hardware.sendNodeConfig('sim-pi', ORDER);
    await vi.runAllTimersAsync();

    expect(results).toEqual([
      {
        nodeId: 'sim-pi',
        id: 'config-1',
        revision: 3,
        accepted: true,
        reason: null,
        refusedPins: [],
      },
    ]);
    expect(hellos[0]).toMatchObject({
      configRevision: 3,
      configId: 'config-1',
      takesConfig: true,
      deadManS: 600,
      capabilities: { gpio: { pins: [6] } },
    });
    await expect(hardware.setPin('sim-pi', BURNER)).rejects.toMatchObject({
      code: ApiErrorCode.PinNotAvailable,
    });
    hardware.onModuleDestroy();
  });

  it('goes back to the default dead-man when it is sent none', async () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const hellos: NodeHello[] = [];
    hardware.hello$.subscribe((hello) => hellos.push(hello));

    await hardware.sendNodeConfig('sim-pi', ORDER);
    await vi.runAllTimersAsync();
    await hardware.sendNodeConfig('sim-pi', {
      ...ORDER,
      revision: 4,
      deadManS: null,
    });
    await vi.runAllTimersAsync();

    expect(hellos.map((hello) => hello.deadManS)).toEqual([600, 30]);
    hardware.onModuleDestroy();
  });

  it('reports the default dead-man from sim-pi, and none from sim-esp32, whose agent predates it', () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const deadManByNode = new Map<string, number | null>();
    hardware.hello$.subscribe((hello) =>
      deadManByNode.set(hello.nodeId, hello.deadManS),
    );

    hardware.start();

    expect(deadManByNode.get('sim-pi')).toBe(30);
    expect(deadManByNode.get('sim-esp32')).toBeNull();
    hardware.onModuleDestroy();
  });

  it('refuses one on a node that takes no settings from the leader', async () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const results: NodeConfigResultReport[] = [];
    hardware.nodeConfigResults$.subscribe((result) => results.push(result));

    await hardware.sendNodeConfig('sim-esp32', ORDER);
    await vi.runAllTimersAsync();

    expect(results[0]).toMatchObject({ accepted: false });
    hardware.onModuleDestroy();
  });
});

describe('FakeHardwareService as a follower', () => {
  function makeFollower(): FakeHardwareService {
    return new FakeHardwareService(
      DEFAULT_FAKE_NODES,
      TICK_MS,
      DEFAULT_STARTING_CLIMATE,
      new FixedClock(new Date('2026-12-27T12:00:00Z')),
      'follower',
    );
  }

  it('leads unless told otherwise', () => {
    expect(new FakeHardwareService().isLeader).toBe(true);
    expect(makeFollower().isLeader).toBe(false);
  });

  it('refuses every command, as the MQTT driver does, and switches nothing', async () => {
    const follower = makeFollower();
    const refusal = { code: ApiErrorCode.ControllerIsFollower };

    await expect(follower.setPin('sim-pi', BURNER)).rejects.toMatchObject(
      refusal,
    );
    await expect(
      follower.sendUpdate('sim-pi', {
        id: 'update-1',
        app: AgentApp.Linux,
        version: '1.2.1',
        manifestUrl: 'http://north-leader:7000/manifest.json',
        manifestSha256: 'b'.repeat(64),
      }),
    ).rejects.toMatchObject(refusal);
    await expect(
      follower.sendNodeConfig('sim-pi', {
        id: 'config-1',
        revision: 1,
        sensor: { kind: 'scd4x', sampleIntervalS: 10 },
        lines: [],
        deadManS: 60,
        boardSettings: null,
      }),
    ).rejects.toMatchObject(refusal);
    await expect(
      follower.sendReboot('sim-pi', 'reboot-1'),
    ).rejects.toMatchObject(refusal);
    expect(follower.getPin('sim-pi', BURNER.pin)).toBeUndefined();
  });
});

describe('FakeHardwareService board', () => {
  const ONE_WIRE_ORDER = {
    id: 'config-1',
    revision: 1,
    sensor: { kind: 'none' as const },
    lines: [{ pin: 6, failsafe: 1 as const }],
    deadManS: 600,
    boardSettings: { isI2cOn: false, oneWirePin: 17 },
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('finds its probes only once it has rebooted into the 1-wire bus it was sent', async () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const hellos: NodeHello[] = [];
    const availability: boolean[] = [];
    hardware.hello$.subscribe((hello) => hellos.push(hello));
    hardware.availability$.subscribe(({ online }) => availability.push(online));

    await hardware.sendNodeConfig('sim-pi', ONE_WIRE_ORDER);
    await vi.runAllTimersAsync();
    expect(hellos[0].board).toMatchObject({
      isRebootNeeded: true,
      oneWirePin: null,
      probes: [],
      nextBootLevels: [{ pin: 6, level: 1 }],
    });

    await hardware.sendReboot('sim-pi', 'reboot-1');
    await vi.runAllTimersAsync();

    expect(availability).toEqual([false, true]);
    expect(hellos[1].board).toMatchObject({
      isRebootNeeded: false,
      oneWirePin: 17,
      bootLevels: [{ pin: 6, level: 1 }],
      rebootAnswer: { id: 'reboot-1', accepted: true },
    });
    expect(hellos[1].board?.probes).toHaveLength(3);
    expect(hellos[1].board?.hostBootId).not.toBe(hellos[0].board?.hostBootId);
    expect(hellos.map((hello) => hello.deadManS)).toEqual([600, 600]);
  });

  it('needs no reboot for another hold time sent with the board settings it already has', async () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const hellos: NodeHello[] = [];
    hardware.hello$.subscribe((hello) => hellos.push(hello));

    await hardware.sendNodeConfig('sim-pi', ONE_WIRE_ORDER);
    await hardware.sendReboot('sim-pi', 'reboot-1');
    await vi.runAllTimersAsync();
    await hardware.sendNodeConfig('sim-pi', {
      ...ONE_WIRE_ORDER,
      revision: 2,
      deadManS: 120,
    });
    await vi.runAllTimersAsync();

    expect(hellos.at(-1)).toMatchObject({
      deadManS: 120,
      board: { isRebootNeeded: false, oneWirePin: 17 },
    });
  });

  it('gives the ESP32 no board, and refuses to reboot it', async () => {
    const hardware = new FakeHardwareService(DEFAULT_FAKE_NODES, TICK_MS);
    const hellos: NodeHello[] = [];
    hardware.hello$.subscribe((hello) => hellos.push(hello));
    hardware.start();

    expect(
      hellos.find((hello) => hello.nodeId === 'sim-esp32')?.board,
    ).toBeNull();
    await expect(
      hardware.sendReboot('sim-esp32', 'reboot-1'),
    ).rejects.toMatchObject({ code: ApiErrorCode.NodeNotRebootable });
    hardware.onModuleDestroy();
  });
});

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  VirtualEnvironmentClock,
  WorldClockUnreadableError,
  parseWorldClockReading,
  readWorldClockOverHttp,
  type WorldClockReading,
} from './virtual-environment-clock';

const WORLD_START = new Date('2026-11-01T06:30:00Z');

class FakeWorld {
  monotonicMilliseconds = 0;
  reading: WorldClockReading = {
    worldTime: WORLD_START,
    speed: 1,
  };
  isAnswering = true;

  readonly readWorldClock = (): Promise<WorldClockReading> =>
    this.isAnswering
      ? Promise.resolve(this.reading)
      : Promise.reject(new Error('connection refused'));

  readonly readMonotonicMilliseconds = (): number => this.monotonicMilliseconds;

  startClock(): Promise<VirtualEnvironmentClock> {
    return VirtualEnvironmentClock.start(
      this.readWorldClock,
      this.readMonotonicMilliseconds,
    );
  }
}

describe('VirtualEnvironmentClock', () => {
  let world: FakeWorld;

  beforeEach(() => {
    world = new FakeWorld();
  });

  it("starts at the world's time, not the host's", async () => {
    const clock = await world.startClock();
    expect(clock.now()).toEqual(WORLD_START);
  });

  it('runs on from there at real speed between readings', async () => {
    const clock = await world.startClock();
    world.monotonicMilliseconds += 90_000;
    expect(clock.now()).toEqual(new Date('2026-11-01T06:31:30Z'));
  });

  it("runs at the world's speed", async () => {
    world.reading = { ...world.reading, speed: 60 };
    const clock = await world.startClock();
    world.monotonicMilliseconds += 1_000;
    expect(clock.now()).toEqual(new Date('2026-11-01T06:31:00Z'));
  });

  it('follows a jump at its next reading', async () => {
    const clock = await world.startClock();
    world.reading = {
      worldTime: new Date('2026-11-01T10:30:00Z'),
      speed: 1,
    };
    await clock.refresh();
    expect(clock.now()).toEqual(new Date('2026-11-01T10:30:00Z'));
  });

  it('never runs backwards, even when a reading lands behind its extrapolation', async () => {
    const clock = await world.startClock();
    world.monotonicMilliseconds += 5_000;
    const before = clock.now();
    world.reading = {
      worldTime: new Date(before.getTime() - 40),
      speed: 1,
    };
    await clock.refresh();
    expect(clock.now().getTime()).toBe(before.getTime());
    world.monotonicMilliseconds += 1_000;
    expect(clock.now().getTime()).toBe(before.getTime() + 960);
  });

  it('refuses to start without a first reading', async () => {
    world.isAnswering = false;
    await expect(world.startClock()).rejects.toThrow('connection refused');
  });

  it('carries on from its last reading while the world does not answer', async () => {
    const clock = await world.startClock();
    world.isAnswering = false;
    world.monotonicMilliseconds += 10_000;
    await clock.refresh();
    expect(clock.now()).toEqual(new Date('2026-11-01T06:30:10Z'));
  });

  it('stops following when the server shuts down', async () => {
    vi.useFakeTimers();
    try {
      const clock = await world.startClock();
      const refresh = vi.spyOn(clock, 'refresh');
      clock.followTheWorld(1_000);
      vi.advanceTimersByTime(2_000);
      expect(refresh).toHaveBeenCalledTimes(2);
      clock.onModuleDestroy();
      vi.advanceTimersByTime(5_000);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('parseWorldClockReading', () => {
  it("reads the world's /clock answer", () => {
    expect(
      parseWorldClockReading({
        sim_time: '2026-11-01T06:30:00+00:00',
        speed: 1.0,
      }),
    ).toEqual({ worldTime: WORLD_START, speed: 1 });
  });

  it.each([
    [{ speed: 1 }],
    [{ sim_time: 'half past eleven', speed: 1 }],
    [{ sim_time: '2026-11-01T06:30:00Z' }],
    [{ sim_time: '2026-11-01T06:30:00Z', speed: 0 }],
    [{ sim_time: '2026-11-01T06:30:00Z', speed: -60 }],
    [null],
  ])('refuses %j rather than guess a time', (body) => {
    expect(() => parseWorldClockReading(body)).toThrow(
      WorldClockUnreadableError,
    );
  });
});

describe('readWorldClockOverHttp', () => {
  let world: Server;
  let worldUrl: string;

  beforeAll(async () => {
    world = createServer((request, response) => {
      if (request.url !== '/clock') {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(
          JSON.stringify({ sim_time: '2026-11-01T06:30:00+00:00', speed: 1 }),
        );
    });
    await new Promise<void>((resolve) => world.listen(0, '127.0.0.1', resolve));
    worldUrl = `http://127.0.0.1:${(world.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((resolve) => world.close(() => resolve())));

  it("reads the world's GET /clock, with or without a trailing slash", async () => {
    await expect(readWorldClockOverHttp(`${worldUrl}/`)).resolves.toEqual({
      worldTime: WORLD_START,
      speed: 1,
    });
  });

  it('refuses a world that does not answer /clock', async () => {
    await expect(
      readWorldClockOverHttp(`${worldUrl}/not-the-world`),
    ).rejects.toThrow(WorldClockUnreadableError);
  });
});

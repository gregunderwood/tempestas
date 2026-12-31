import { ConfigService } from '@nestjs/config';
import { Clock, SystemClock } from './clock';
import {
  VirtualClockRefusedError,
  createEnvironmentClock,
  environmentClockProvider,
} from './environment-clock';
import { EnvironmentSetting } from './environment-setting';
import {
  VirtualEnvironmentClock,
  type WorldClockReading,
} from './virtual-environment-clock';

const WORLD_URL = 'http://127.0.0.1:7100';
const WORLD_TIME = new Date('2026-11-01T06:30:00Z');

function answerWithWorldTime(): Promise<WorldClockReading> {
  return Promise.resolve({ worldTime: WORLD_TIME, speed: 1 });
}

describe('createEnvironmentClock', () => {
  const clocksToStop: Clock[] = [];

  afterEach(() => {
    for (const clock of clocksToStop.splice(0)) {
      if (clock instanceof VirtualEnvironmentClock) clock.onModuleDestroy();
    }
  });

  it('is the system clock when no clock is configured, in any environment', async () => {
    await expect(
      createEnvironmentClock('production', undefined),
    ).resolves.toBeInstanceOf(SystemClock);
    await expect(
      createEnvironmentClock('sandbox', '  '),
    ).resolves.toBeInstanceOf(SystemClock);
  });

  it("follows the world's clock in a virtual environment", async () => {
    const readWorldClockAt = vi.fn(answerWithWorldTime);
    const clock = await createEnvironmentClock(
      'sandbox',
      WORLD_URL,
      readWorldClockAt,
    );
    clocksToStop.push(clock);

    expect(clock).toBeInstanceOf(VirtualEnvironmentClock);
    expect(readWorldClockAt).toHaveBeenCalledWith(WORLD_URL);
    expect(clock.now().getTime()).toBeGreaterThanOrEqual(WORLD_TIME.getTime());
  });

  // Command lifetimes, heartbeat timeouts and stale windows are safety code on a real controller.
  it('refuses a clock setting on a production server, without ever reading it', async () => {
    const readWorldClockAt = vi.fn(answerWithWorldTime);
    await expect(
      createEnvironmentClock('production', WORLD_URL, readWorldClockAt),
    ).rejects.toThrow(VirtualClockRefusedError);
    expect(readWorldClockAt).not.toHaveBeenCalled();
  });

  it('says why it refused, and how to start', async () => {
    await expect(
      createEnvironmentClock('production', WORLD_URL, answerWithWorldTime),
    ).rejects.toThrow(
      'TEMPESTAS_CLOCK_URL is set, and environment "production" is real: a production server follows only its own clock. Unset it, or name a virtual environment.',
    );
  });

  it("refuses to start a virtual environment whose world's clock cannot be read", async () => {
    await expect(
      createEnvironmentClock('sandbox', WORLD_URL, () =>
        Promise.reject(new Error('connection refused')),
      ),
    ).rejects.toThrow('connection refused');
  });
});

describe('environmentClockProvider', () => {
  async function resolveClock(
    settings: Record<string, string>,
  ): Promise<Clock> {
    const config = new ConfigService(settings);
    return await environmentClockProvider.useFactory(
      new EnvironmentSetting(config),
      config,
    );
  }

  // An unset environment is production, so a controller configured before environments existed refuses too.
  it.each<Record<string, string>>([
    {},
    { TEMPESTAS_ENVIRONMENT: 'production' },
  ])(
    'refuses to start a production server (%j) given TEMPESTAS_CLOCK_URL',
    async (environment) => {
      await expect(
        resolveClock({ ...environment, TEMPESTAS_CLOCK_URL: WORLD_URL }),
      ).rejects.toThrow(VirtualClockRefusedError);
    },
  );

  it('gives a production server the system clock', async () => {
    await expect(resolveClock({})).resolves.toBeInstanceOf(SystemClock);
  });
});

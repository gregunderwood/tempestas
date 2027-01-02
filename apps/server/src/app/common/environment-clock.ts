import { Logger, type FactoryProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isVirtualEnvironment, type EnvironmentName } from '@tempestas/domain';
import { Clock, SystemClock } from './clock';
import { EnvironmentSetting } from './environment-setting';
import {
  VirtualEnvironmentClock,
  readWorldClockOverHttp,
  type WorldClockReading,
} from './virtual-environment-clock';

export const CLOCK_URL_SETTING = 'TEMPESTAS_CLOCK_URL';

export class VirtualClockRefusedError extends Error {}

type ReadWorldClockAt = (worldUrl: string) => Promise<WorldClockReading>;

// Command lifetimes and stale windows are safety code; a clock that can jump must never reach a real controller.
export async function createEnvironmentClock(
  environment: EnvironmentName,
  configuredClockUrl: string | undefined,
  readWorldClockAt: ReadWorldClockAt = readWorldClockOverHttp,
): Promise<Clock> {
  const clockUrl = configuredClockUrl?.trim();
  if (!clockUrl) {
    return new SystemClock();
  }
  if (!isVirtualEnvironment(environment)) {
    throw new VirtualClockRefusedError(
      `${CLOCK_URL_SETTING} is set, and environment "${environment}" is real: ` +
        'a production server follows only its own clock. Unset it, or name a virtual environment.',
    );
  }
  const clock = await VirtualEnvironmentClock.start(() =>
    readWorldClockAt(clockUrl),
  );
  clock.followTheWorld();
  new Logger('EnvironmentClock').log(
    `Virtual environment "${environment}" follows the world's clock at ${clockUrl}: it reads ${clock.now().toISOString()}`,
  );
  return clock;
}

export const environmentClockProvider: FactoryProvider<Clock> = {
  provide: Clock,
  inject: [EnvironmentSetting, ConfigService],
  useFactory: (
    environment: EnvironmentSetting,
    config: ConfigService,
  ): Promise<Clock> =>
    createEnvironmentClock(
      environment.name,
      config.get<string>(CLOCK_URL_SETTING),
    ),
};

import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { Clock } from './clock';
import { describeError } from './describe-error';

/** Often enough that a jump reaches the rules within a few seconds of the world making it. */
export const WORLD_CLOCK_FOLLOW_INTERVAL_MS = 5_000;
const WORLD_CLOCK_READ_TIMEOUT_MS = 2_000;
const WORLD_CLOCK_PATH = '/clock';

export interface WorldClockReading {
  worldTime: Date;
  speed: number;
}

export type ReadWorldClock = () => Promise<WorldClockReading>;
export type ReadMonotonicMilliseconds = () => number;

interface Anchor {
  worldMilliseconds: number;
  monotonicMilliseconds: number;
  speed: number;
}

export class WorldClockUnreadableError extends Error {}

// Follows the world's clock, so a reading, the rule that judges it and the command it causes agree.
export class VirtualEnvironmentClock extends Clock implements OnModuleDestroy {
  private readonly logger = new Logger(VirtualEnvironmentClock.name);
  private latestReturnedMilliseconds = Number.NEGATIVE_INFINITY;
  private isWorldUnreachable = false;
  private followTimer: NodeJS.Timeout | undefined;

  private constructor(
    private readonly readWorldClock: ReadWorldClock,
    private readonly readMonotonicMilliseconds: ReadMonotonicMilliseconds,
    private anchor: Anchor,
  ) {
    super();
  }

  static async start(
    readWorldClock: ReadWorldClock,
    readMonotonicMilliseconds: ReadMonotonicMilliseconds = () =>
      performance.now(),
  ): Promise<VirtualEnvironmentClock> {
    const firstReading = await readWorldClock();
    return new VirtualEnvironmentClock(
      readWorldClock,
      readMonotonicMilliseconds,
      anchorAt(firstReading, readMonotonicMilliseconds()),
    );
  }

  now(): Date {
    const { worldMilliseconds, monotonicMilliseconds, speed } = this.anchor;
    const elapsedMilliseconds =
      this.readMonotonicMilliseconds() - monotonicMilliseconds;
    const followedMilliseconds =
      worldMilliseconds + elapsedMilliseconds * speed;
    // A later reading can land a few milliseconds behind the extrapolation; time here never runs backwards.
    this.latestReturnedMilliseconds = Math.max(
      this.latestReturnedMilliseconds,
      followedMilliseconds,
    );
    return new Date(this.latestReturnedMilliseconds);
  }

  async refresh(): Promise<void> {
    try {
      const reading = await this.readWorldClock();
      this.anchor = anchorAt(reading, this.readMonotonicMilliseconds());
      this.noteWorldReachable();
    } catch (error: unknown) {
      this.noteWorldUnreachable(error);
    }
  }

  followTheWorld(intervalMilliseconds = WORLD_CLOCK_FOLLOW_INTERVAL_MS): void {
    this.followTimer = setInterval(
      () => void this.refresh(),
      intervalMilliseconds,
    );
    this.followTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.followTimer);
  }

  private noteWorldReachable(): void {
    if (!this.isWorldUnreachable) return;
    this.isWorldUnreachable = false;
    this.logger.log('The world answers again; following its clock');
  }

  private noteWorldUnreachable(error: unknown): void {
    if (this.isWorldUnreachable) return;
    this.isWorldUnreachable = true;
    this.logger.warn(
      `Cannot read the world's clock (${describeError(error)}); carrying on from its last reading`,
    );
  }
}

function anchorAt(
  reading: WorldClockReading,
  monotonicMilliseconds: number,
): Anchor {
  return {
    worldMilliseconds: reading.worldTime.getTime(),
    monotonicMilliseconds,
    speed: reading.speed,
  };
}

export async function readWorldClockOverHttp(
  worldUrl: string,
): Promise<WorldClockReading> {
  const clockUrl = `${worldUrl.replace(/\/+$/, '')}${WORLD_CLOCK_PATH}`;
  const response = await fetch(clockUrl, {
    signal: AbortSignal.timeout(WORLD_CLOCK_READ_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new WorldClockUnreadableError(
      `GET ${clockUrl} answered ${response.status}`,
    );
  }
  return parseWorldClockReading(await response.json());
}

export function parseWorldClockReading(body: unknown): WorldClockReading {
  const { sim_time: worldTimeText, speed } = (body ?? {}) as Record<
    string,
    unknown
  >;
  const worldTime = new Date(String(worldTimeText));
  if (typeof worldTimeText !== 'string' || Number.isNaN(worldTime.getTime())) {
    throw new WorldClockUnreadableError(
      `the world's clock has no readable sim_time: ${String(worldTimeText)}`,
    );
  }
  if (!isPositiveSpeed(speed)) {
    throw new WorldClockUnreadableError(
      `the world's clock has no positive speed: ${String(speed)}`,
    );
  }
  return { worldTime, speed };
}

function isPositiveSpeed(speed: unknown): speed is number {
  return typeof speed === 'number' && Number.isFinite(speed) && speed > 0;
}

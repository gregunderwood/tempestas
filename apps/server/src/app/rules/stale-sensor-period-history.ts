import {
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  type Repository,
} from 'typeorm';
import type { ReadingWindow } from '../readings/reading-window';
import type { StaleSensorPeriodEntity } from './models';

/** Every period that overlaps the window, still-open ones included, newest first. */
export function findStaleSensorPeriodsOverlapping(
  periods: Repository<StaleSensorPeriodEntity>,
  window: ReadingWindow,
): Promise<StaleSensorPeriodEntity[]> {
  const startedBeforeTheWindowEnds = LessThanOrEqual(window.to);
  return periods.find({
    where: [
      { startedAt: startedBeforeTheWindowEnds, endedAt: IsNull() },
      {
        startedAt: startedBeforeTheWindowEnds,
        endedAt: MoreThanOrEqual(window.from),
      },
    ],
    order: { startedAt: 'DESC' },
  });
}

import { describe, expect, it } from 'vitest';
import {
  findHeaterRuns,
  NIGHT_HOURS,
  PUMPHOUSE_HEATER_RULE,
  simulateColdNight,
} from './cold-night';

describe('the cold night on the home page', () => {
  const night = simulateColdNight(PUMPHOUSE_HEATER_RULE);

  it('freezes outside and never inside', () => {
    expect(
      Math.min(...night.map((moment) => moment.outsideCelsius)),
    ).toBeLessThan(-10);
    expect(
      Math.min(...night.map((moment) => moment.insideCelsius)),
    ).toBeGreaterThan(0);
  });

  it('starts the heater only below its on point and stops it only above its off point', () => {
    night.slice(1).forEach((moment, index) => {
      const wasHeaterOn = night[index].isHeaterOn;
      if (moment.isHeaterOn && !wasHeaterOn)
        expect(moment.insideCelsius).toBeLessThan(2);
      if (!moment.isHeaterOn && wasHeaterOn)
        expect(moment.insideCelsius).toBeGreaterThan(5);
    });
  });

  it('gives the heater runs in order, inside the night', () => {
    const runs = findHeaterRuns(night);
    expect(runs.length).toBeGreaterThan(1);
    runs.forEach((run) => {
      expect(run.endHour).toBeGreaterThan(run.startHour);
      expect(run.endHour).toBeLessThanOrEqual(NIGHT_HOURS);
    });
  });
});

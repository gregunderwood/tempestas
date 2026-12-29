export interface HeatingRule {
  onBelowCelsius: number;
  offAboveCelsius: number;
}

export interface NightMoment {
  hoursSinceDusk: number;
  outsideCelsius: number;
  insideCelsius: number;
  isHeaterOn: boolean;
}

export interface HeaterRun {
  startHour: number;
  endHour: number;
}

export const NIGHT_HOURS = 14;
export const PUMPHOUSE_HEATER_RULE: HeatingRule = {
  onBelowCelsius: 2,
  offAboveCelsius: 5,
};

const MINUTES_PER_STEP = 5;
const STEPS_PER_HOUR = 60 / MINUTES_PER_STEP;
const DUSK_INSIDE_CELSIUS = 9;
const DUSK_OUTSIDE_CELSIUS = 1;
const COLDEST_OUTSIDE_CELSIUS = -11;
const COLDEST_HOUR = 11;
const HEAT_LOST_PER_HOUR = 0.22;
const HEATER_CELSIUS_PER_HOUR = 6;

export function simulateColdNight(rule: HeatingRule): NightMoment[] {
  const night: NightMoment[] = [];
  let insideCelsius = DUSK_INSIDE_CELSIUS;
  let isHeaterOn = false;
  for (let step = 0; step <= NIGHT_HOURS * STEPS_PER_HOUR; step += 1) {
    const hoursSinceDusk = step / STEPS_PER_HOUR;
    const outsideCelsius = readOutsideCelsius(hoursSinceDusk);
    isHeaterOn = decideHeater(rule, insideCelsius, isHeaterOn);
    night.push({ hoursSinceDusk, outsideCelsius, insideCelsius, isHeaterOn });
    const lost = (insideCelsius - outsideCelsius) * HEAT_LOST_PER_HOUR;
    const gained = isHeaterOn ? HEATER_CELSIUS_PER_HOUR : 0;
    insideCelsius += (gained - lost) / STEPS_PER_HOUR;
  }
  return night;
}

export function findHeaterRuns(night: NightMoment[]): HeaterRun[] {
  const runs: HeaterRun[] = [];
  let startHour: number | null = null;
  for (const moment of night) {
    if (moment.isHeaterOn) {
      startHour ??= moment.hoursSinceDusk;
    } else if (startHour !== null) {
      runs.push({ startHour, endHour: moment.hoursSinceDusk });
      startHour = null;
    }
  }
  if (startHour !== null) runs.push({ startHour, endHour: NIGHT_HOURS });
  return runs;
}

function decideHeater(
  rule: HeatingRule,
  insideCelsius: number,
  wasHeaterOn: boolean,
): boolean {
  if (insideCelsius < rule.onBelowCelsius) return true;
  if (insideCelsius > rule.offAboveCelsius) return false;
  return wasHeaterOn;
}

function readOutsideCelsius(hoursSinceDusk: number): number {
  const progress = Math.sin((hoursSinceDusk / COLDEST_HOUR) * (Math.PI / 2));
  return (
    DUSK_OUTSIDE_CELSIUS +
    (COLDEST_OUTSIDE_CELSIUS - DUSK_OUTSIDE_CELSIUS) * progress
  );
}

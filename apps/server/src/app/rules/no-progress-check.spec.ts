import {
  DeviceRole,
  type ClimateSample,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import {
  MILLISECONDS_PER_SECOND,
  SECONDS_PER_MINUTE,
} from '../common/time-units';
import type { DeviceTimes } from '../devices/device-state';
import type { BurnerObservation } from './burner-watch';
import {
  NoProgressCheck,
  PROGRESS_THRESHOLDS,
  isMakingProgress,
} from './no-progress-check';

// 12:00 and 02:00 in Vancouver, either side of the 06:30-18:30 day window.
const NOON_MINUTES = 12 * 60;
const TWO_AM_MINUTES = 2 * 60;
const TURNED_ON_AT = new Date('2026-11-24T10:00:00Z');
const SAMPLE_SPACING_SECONDS = 10;

const NIGHT = PROGRESS_THRESHOLDS.temperature;
const DAY = PROGRESS_THRESHOLDS.co2;
const NIGHT_SAMPLES_PER_WINDOW =
  NIGHT.windowSeconds / SAMPLE_SPACING_SECONDS + 1;
const DAY_SAMPLES_PER_WINDOW = DAY.windowSeconds / SAMPLE_SPACING_SECONDS + 1;

// A greenhouse at 2.5 C losing heat to the frost: what an unlit burner leaves.
const COOLING_STEP_C = -0.005;
// A lit burner nets about 0.03 C/min against that loss: half its 0.067 C/min gross.
const HEATING_STEP_C = 0.005;
// By day the plants and the leak draw CO2 down at some 30 ppm/min with nothing burning.
const DRAWDOWN_STEP_PPM = -5;
// apps/sim/greenhouse-model.json: a lit burner's heat, and the provisional coupling that loses it to outdoors.
const LIT_BURNER_C_PER_MINUTE = 0.067;
const THERMAL_COUPLING_PER_MINUTE = 0.02;
const HARD_FROST_OUTDOOR_C = -5;
// Within the SCD4x's repeatability.
const TEMPERATURE_NOISE_C = 0.03;
const CO2_NOISE_PPM = 8;

function rulesConfig(
  overrides: Partial<ZoneRulesConfig> = {},
): ZoneRulesConfig {
  return {
    enabledRoles: [DeviceRole.Co2Generator],
    sensorPolicy: { default: { source: 'mean', maxAgeMs: 120_000 } },
    daylight: { start: '06:30', end: '18:30' },
    rules: {
      [DeviceRole.Co2Generator]: {
        kind: 'co2-burner',
        dayOffAtC: 26,
        nightOnBelowC: 3,
        co2OnPpm: 1400,
        co2OffPpm: 1500,
        onStale: 'hold',
      },
    },
    timezone: 'America/Vancouver',
    ...overrides,
  };
}

function burnerOn(onAt: Date = TURNED_ON_AT): DeviceTimes {
  return {
    onAt,
    offAt: new Date(onAt.getTime() - 600 * MILLISECONDS_PER_SECOND),
    onDelayDuration: 300,
  };
}

function burnerOff(): DeviceTimes {
  return {
    onAt: TURNED_ON_AT,
    offAt: secondsAfterTurnOn(3600),
    onDelayDuration: 300,
  };
}

function switchedOn(): DeviceTimes {
  return { onAt: TURNED_ON_AT, offAt: null, onDelayDuration: 0 };
}

function secondsAfterTurnOn(seconds: number): Date {
  return new Date(TURNED_ON_AT.getTime() + seconds * MILLISECONDS_PER_SECOND);
}

function climate(
  observedAt: Date,
  values: { co2Ppm?: number | null; temperatureC?: number },
): ClimateSample {
  return {
    temperatureC: values.temperatureC ?? 2.5,
    co2Ppm: values.co2Ppm === undefined ? 1300 : values.co2Ppm,
    observedAt: observedAt.toISOString(),
    sourceNodeIds: ['sim-greenhouse'],
    sourceSensorIds: ['sim-greenhouse/scd4x'],
    decidingSensorIds: ['sim-greenhouse/scd4x'],
    co2DecidingSensorIds: ['sim-greenhouse/scd4x'],
  };
}

function observation(
  overrides: Partial<BurnerObservation> = {},
): BurnerObservation {
  return {
    zoneSlug: 'greenhouse',
    zoneName: 'Greenhouse',
    config: rulesConfig(),
    minutesSinceMidnightLocal: TWO_AM_MINUTES,
    climate: climate(TURNED_ON_AT, {}),
    devices: [burnerOn()],
    otherHeatSources: [],
    ventingSources: [],
    ...overrides,
  };
}

function steadySeries(
  from: number,
  step: number,
  sampleCount: number,
): number[] {
  return Array.from(
    { length: sampleCount },
    (_unused, index) => from + index * step,
  );
}

function addAlternatingNoise(
  series: readonly number[],
  noise: number,
): number[] {
  return series.map((value, index) =>
    index % 2 === 0 ? value + noise : value - noise,
  );
}

// One night observation per sample, every 10 s from `startSeconds` after the on command.
function feedNight(
  check: NoProgressCheck,
  temperatures: readonly number[],
  startSeconds: number,
  overrides: Partial<BurnerObservation> = {},
): void {
  temperatures.forEach((temperatureC, index) => {
    const observedAt = secondsAfterTurnOn(
      startSeconds + index * SAMPLE_SPACING_SECONDS,
    );
    check.observe(
      observation({
        climate: climate(observedAt, { temperatureC }),
        ...overrides,
      }),
    );
  });
}

// One day observation per sample, every 10 s from `startSeconds` after the on command.
function feedDay(
  check: NoProgressCheck,
  co2Series: readonly (number | null)[],
  startSeconds: number,
  overrides: Partial<BurnerObservation> = {},
): void {
  co2Series.forEach((co2Ppm, index) => {
    const observedAt = secondsAfterTurnOn(
      startSeconds + index * SAMPLE_SPACING_SECONDS,
    );
    check.observe(
      observation({
        minutesSinceMidnightLocal: NOON_MINUTES,
        climate: climate(observedAt, { co2Ppm }),
        ...overrides,
      }),
    );
  });
}

// Whether the check reports the burner after each sample, fed as feedNight does.
function feedNightNoticingEach(
  check: NoProgressCheck,
  temperatures: readonly number[],
  startSeconds: number,
  overrides: Partial<BurnerObservation> = {},
): boolean[] {
  return temperatures.map((temperatureC, index) => {
    feedNight(
      check,
      [temperatureC],
      startSeconds + index * SAMPLE_SPACING_SECONDS,
      overrides,
    );
    return check.findNoProgressControls().length === 1;
  });
}

function nightAfterSettle(index: number): number {
  return NIGHT.settleSeconds + index * SAMPLE_SPACING_SECONDS;
}

function raiseNightAlarm(check: NoProgressCheck): void {
  feedNight(
    check,
    steadySeries(2.5, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
    NIGHT.settleSeconds,
  );
  expect(check.findNoProgressControls()).toHaveLength(1);
}

describe('a burner kept on while its zone does not rise', () => {
  it('is reported by night, naming co2_generator, when the temperature falls across a window', () => {
    const check = new NoProgressCheck();
    feedNight(
      check,
      steadySeries(2.5, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
    );

    expect(check.findNoProgressControls()).toEqual([
      {
        zoneSlug: 'greenhouse',
        zoneName: 'Greenhouse',
        role: DeviceRole.Co2Generator,
        turnedOnAt: TURNED_ON_AT.toISOString(),
        metric: 'temperature',
        risenBy: expect.closeTo(-0.3, 5),
      },
    ]);
  });

  it('is reported by night when the temperature holds flat', () => {
    const check = new NoProgressCheck();
    feedNight(
      check,
      steadySeries(2.5, 0, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('is reported by night for a lit burner the frost outruns', () => {
    const check = new NoProgressCheck();
    const insideC = 3;
    const netCPerMinute =
      LIT_BURNER_C_PER_MINUTE -
      THERMAL_COUPLING_PER_MINUTE * (insideC - HARD_FROST_OUTDOOR_C);
    const stepC = (netCPerMinute * SAMPLE_SPACING_SECONDS) / SECONDS_PER_MINUTE;
    feedNight(
      check,
      steadySeries(insideC, stepC, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('is reported by day when CO2 falls across a window', () => {
    const check = new NoProgressCheck();
    feedDay(
      check,
      steadySeries(1300, DRAWDOWN_STEP_PPM, DAY_SAMPLES_PER_WINDOW),
      DAY.settleSeconds,
    );

    expect(check.findNoProgressControls()).toEqual([
      expect.objectContaining({
        role: DeviceRole.Co2Generator,
        metric: 'co2',
        risenBy: expect.closeTo(-150, 5),
      }),
    ]);
  });

  it('is not reported for a burner that heats', () => {
    const check = new NoProgressCheck();
    feedNight(
      check,
      steadySeries(2.5, HEATING_STEP_C, NIGHT_SAMPLES_PER_WINDOW * 3),
      NIGHT.settleSeconds,
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('is not reported for a burner that enriches by day', () => {
    const check = new NoProgressCheck();
    feedDay(
      check,
      steadySeries(1100, 8, DAY_SAMPLES_PER_WINDOW * 3),
      DAY.settleSeconds,
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('is not reported while its output is still on the way to the sensor', () => {
    const check = new NoProgressCheck();
    const samplesBeforeSettled = DAY.settleSeconds / SAMPLE_SPACING_SECONDS;
    feedDay(
      check,
      steadySeries(1300, DRAWDOWN_STEP_PPM, samplesBeforeSettled),
      0,
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('starts its window only once the output has had time to show', () => {
    const check = new NoProgressCheck();
    const samplesBeforeSettled = NIGHT.settleSeconds / SAMPLE_SPACING_SECONDS;
    feedNight(
      check,
      steadySeries(2.5, COOLING_STEP_C, samplesBeforeSettled),
      0,
    );
    feedNight(
      check,
      steadySeries(2.0, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW - 1),
      NIGHT.settleSeconds,
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('is not reported by night while the lights warm the zone', () => {
    const check = new NoProgressCheck();
    feedNight(
      check,
      steadySeries(2.5, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
      { otherHeatSources: [switchedOn()] },
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('is not reported by night just after a heater turned off', () => {
    const check = new NoProgressCheck();
    const temperatures = steadySeries(
      2.5,
      COOLING_STEP_C,
      NIGHT_SAMPLES_PER_WINDOW,
    );
    for (const [index, temperatureC] of temperatures.entries()) {
      const startSeconds = nightAfterSettle(index);
      const heaterJustOff: DeviceTimes = {
        onAt: TURNED_ON_AT,
        offAt: secondsAfterTurnOn(startSeconds - 60),
        onDelayDuration: 0,
      };
      feedNight(check, [temperatureC], startSeconds, {
        otherHeatSources: [heaterJustOff],
      });
    }

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('judges by CO2 by day whatever other heat runs', () => {
    const check = new NoProgressCheck();
    feedDay(
      check,
      steadySeries(1300, DRAWDOWN_STEP_PPM, DAY_SAMPLES_PER_WINDOW),
      DAY.settleSeconds,
      { otherHeatSources: [switchedOn()] },
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('is not reported by day while the exhaust fan vents the zone', () => {
    const check = new NoProgressCheck();
    feedDay(
      check,
      steadySeries(1300, DRAWDOWN_STEP_PPM, DAY_SAMPLES_PER_WINDOW),
      DAY.settleSeconds,
      { ventingSources: [switchedOn()] },
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('is not reported by day just after the exhaust fan turned off', () => {
    const check = new NoProgressCheck();
    const co2Series = steadySeries(
      1300,
      DRAWDOWN_STEP_PPM,
      DAY_SAMPLES_PER_WINDOW,
    );
    for (const [index, co2Ppm] of co2Series.entries()) {
      const startSeconds = DAY.settleSeconds + index * SAMPLE_SPACING_SECONDS;
      const fanJustOff: DeviceTimes = {
        onAt: TURNED_ON_AT,
        offAt: secondsAfterTurnOn(startSeconds - 240),
        onDelayDuration: 0,
      };
      feedDay(check, [co2Ppm], startSeconds, {
        ventingSources: [fanJustOff],
      });
    }

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('judges by temperature by night whatever the exhaust fan does', () => {
    const check = new NoProgressCheck();
    feedNight(
      check,
      steadySeries(2.5, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
      { ventingSources: [switchedOn()] },
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('times its run from the earliest of its devices still on', () => {
    const check = new NoProgressCheck();
    const laterBurner = burnerOn(secondsAfterTurnOn(120));
    feedNight(
      check,
      steadySeries(2.5, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
      { devices: [laterBurner, burnerOn()] },
    );

    expect(check.findNoProgressControls()).toEqual([
      expect.objectContaining({ turnedOnAt: TURNED_ON_AT.toISOString() }),
    ]);
  });
});

describe('a raised alarm', () => {
  it('outlasts a tick with no reading at all', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    check.observe(observation({ climate: undefined }));

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('outlasts a day sample with no CO2', () => {
    const check = new NoProgressCheck();
    feedDay(
      check,
      steadySeries(1300, DRAWDOWN_STEP_PPM, DAY_SAMPLES_PER_WINDOW),
      DAY.settleSeconds,
    );
    feedDay(
      check,
      [null],
      DAY.settleSeconds + DAY_SAMPLES_PER_WINDOW * SAMPLE_SPACING_SECONDS,
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('outlasts other heat switching on at night', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    feedNight(
      check,
      steadySeries(2.2, HEATING_STEP_C * 4, NIGHT_SAMPLES_PER_WINDOW),
      nightAfterSettle(NIGHT_SAMPLES_PER_WINDOW),
      { otherHeatSources: [switchedOn()] },
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('outlasts other heat turning off while the zone keeps falling', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    const lightsOnSeconds = nightAfterSettle(NIGHT_SAMPLES_PER_WINDOW);
    const lightsSampleCount = 2 * NIGHT_SAMPLES_PER_WINDOW;
    const warmedByLightsStep = 1 / lightsSampleCount;
    feedNight(
      check,
      steadySeries(2.2, warmedByLightsStep, lightsSampleCount),
      lightsOnSeconds,
      { otherHeatSources: [switchedOn()] },
    );
    const lightsOffSeconds =
      lightsOnSeconds + lightsSampleCount * SAMPLE_SPACING_SECONDS;
    const lightsOff: DeviceTimes = {
      onAt: TURNED_ON_AT,
      offAt: secondsAfterTurnOn(lightsOffSeconds),
      onDelayDuration: 0,
    };
    const noticed = feedNightNoticingEach(
      check,
      steadySeries(3.2, COOLING_STEP_C, 2 * NIGHT_SAMPLES_PER_WINDOW),
      lightsOffSeconds,
      { otherHeatSources: [lightsOff] },
    );

    expect(noticed).not.toContain(false);
  });

  it('outlasts the exhaust fan venting by day', () => {
    const check = new NoProgressCheck();
    feedDay(
      check,
      steadySeries(1300, DRAWDOWN_STEP_PPM, DAY_SAMPLES_PER_WINDOW),
      DAY.settleSeconds,
    );
    feedDay(
      check,
      steadySeries(1150, 2 * DAY.minimumRise, DAY_SAMPLES_PER_WINDOW),
      DAY.settleSeconds + DAY_SAMPLES_PER_WINDOW * SAMPLE_SPACING_SECONDS,
      { ventingSources: [switchedOn()] },
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('outlasts the night ending, then judges the day by CO2', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    const dayStartSeconds = nightAfterSettle(NIGHT_SAMPLES_PER_WINDOW);
    feedDay(check, steadySeries(1300, DRAWDOWN_STEP_PPM, 3), dayStartSeconds);
    expect(check.findNoProgressControls()).toEqual([
      expect.objectContaining({ metric: 'temperature' }),
    ]);

    feedDay(
      check,
      steadySeries(1285, DRAWDOWN_STEP_PPM, DAY_SAMPLES_PER_WINDOW),
      dayStartSeconds + 3 * SAMPLE_SPACING_SECONDS,
    );
    expect(check.findNoProgressControls()).toEqual([
      expect.objectContaining({ metric: 'co2' }),
    ]);
  });

  it('outlasts sensor noise on a burner that still does not heat', () => {
    const check = new NoProgressCheck();
    const noisyCooling = addAlternatingNoise(
      steadySeries(2.5, COOLING_STEP_C / 5, NIGHT_SAMPLES_PER_WINDOW * 4),
      TEMPERATURE_NOISE_C,
    );
    const noticed = feedNightNoticingEach(
      check,
      noisyCooling,
      NIGHT.settleSeconds,
    );

    expect(noticed.slice(NIGHT_SAMPLES_PER_WINDOW - 1)).not.toContain(false);
  });

  it('outlasts a slight rise that would not have kept it down', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    const slightRiseStep =
      (NIGHT.minimumRise * 1.5) / (NIGHT_SAMPLES_PER_WINDOW - 1);
    feedNight(
      check,
      steadySeries(2.2, slightRiseStep, NIGHT_SAMPLES_PER_WINDOW),
      nightAfterSettle(NIGHT_SAMPLES_PER_WINDOW),
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
  });

  it('clears once the zone warms clearly across a whole window', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    feedNight(
      check,
      addAlternatingNoise(
        steadySeries(2.2, HEATING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
        TEMPERATURE_NOISE_C,
      ),
      nightAfterSettle(NIGHT_SAMPLES_PER_WINDOW),
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('clears once CO2 climbs clearly by day', () => {
    const check = new NoProgressCheck();
    feedDay(
      check,
      steadySeries(1300, DRAWDOWN_STEP_PPM, DAY_SAMPLES_PER_WINDOW),
      DAY.settleSeconds,
    );
    feedDay(
      check,
      addAlternatingNoise(
        steadySeries(1150, 8, DAY_SAMPLES_PER_WINDOW),
        CO2_NOISE_PPM,
      ),
      DAY.settleSeconds + DAY_SAMPLES_PER_WINDOW * SAMPLE_SPACING_SECONDS,
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('clears when the burner is turned off', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    check.observe(observation({ devices: [burnerOff()] }));

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('clears on a new on command, which is judged from its own settle', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    const turnedOnAgainAt = secondsAfterTurnOn(3600);
    check.observe(
      observation({
        devices: [burnerOn(turnedOnAgainAt)],
        climate: climate(turnedOnAgainAt, { temperatureC: 2 }),
      }),
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('clears for a leader that has been demoted', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    check.forgetAll();

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('is forgotten with a zone that no longer exists', () => {
    const check = new NoProgressCheck();
    raiseNightAlarm(check);
    check.forgetZonesOtherThan(['pumphouse']);

    expect(check.findNoProgressControls()).toEqual([]);
  });
});

describe('a burner the check does not watch', () => {
  it.each<[string, Partial<BurnerObservation>]>([
    [
      'the zone does not own the role',
      { config: rulesConfig({ enabledRoles: [] }) },
    ],
    ['the role has no device', { devices: [] }],
    ['the burner is off', { devices: [burnerOff()] }],
    [
      'the burner has never been turned on',
      { devices: [{ onAt: null, offAt: null, onDelayDuration: 300 }] },
    ],
  ])('raises nothing when %s', (_case, overrides) => {
    const check = new NoProgressCheck();
    feedNight(
      check,
      steadySeries(2.5, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
      overrides,
    );

    expect(check.findNoProgressControls()).toEqual([]);
  });

  it('raises nothing while its sensors are stale', () => {
    const check = new NoProgressCheck();
    for (let index = 0; index < NIGHT_SAMPLES_PER_WINDOW; index += 1) {
      check.observe(observation({ climate: undefined }));
    }

    expect(check.findNoProgressControls()).toEqual([]);
  });
});

// docs/Safety.md layer 3: alarm and surface it, never cut the heat.
describe('what the check can reach', () => {
  it('is built from nothing, so it has no way to command a device', () => {
    expect(NoProgressCheck.length).toBe(0);
  });

  it('raises its problem without changing what it was shown', () => {
    const check = new NoProgressCheck();
    const devices = [burnerOn()];
    const devicesBefore = structuredClone(devices);
    feedNight(
      check,
      steadySeries(2.5, COOLING_STEP_C, NIGHT_SAMPLES_PER_WINDOW),
      NIGHT.settleSeconds,
      { devices },
    );

    expect(check.findNoProgressControls()).toHaveLength(1);
    expect(devices).toEqual(devicesBefore);
  });
});

describe('isMakingProgress', () => {
  it('needs the minimum rise before an alarm is raised', () => {
    expect(isMakingProgress(NIGHT.minimumRise, NIGHT, false)).toBe(true);
    expect(isMakingProgress(NIGHT.minimumRise * 0.9, NIGHT, false)).toBe(false);
  });

  it('needs twice the minimum rise to clear a raised alarm', () => {
    expect(isMakingProgress(NIGHT.minimumRise * 1.9, NIGHT, true)).toBe(false);
    expect(isMakingProgress(NIGHT.minimumRise * 2, NIGHT, true)).toBe(true);
  });
});

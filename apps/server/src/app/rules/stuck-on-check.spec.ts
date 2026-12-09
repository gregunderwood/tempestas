import {
  DeviceRole,
  type ClimateSample,
  type ZoneRulesConfig,
} from '@tempestas/domain';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import type { DeviceTimes } from '../devices/device-state';
import { MINIMUM_WINDOW_SAMPLES, type BurnerObservation } from './burner-watch';
import {
  RISE_THRESHOLDS,
  StuckOnCheck,
  measureRiseKeepingAlarm,
  measureSustainedRise,
} from './stuck-on-check';

// 12:00 and 02:00 in Vancouver, either side of the 06:30-18:30 day window.
const NOON_MINUTES = 12 * 60;
const TWO_AM_MINUTES = 2 * 60;
const TURNED_OFF_AT = new Date('2026-11-24T19:07:00Z');
const SAMPLE_SPACING_SECONDS = 10;

// A stuck burner nets about +45 ppm/min past its cut-off: 7.5 ppm a sample.
const STUCK_CO2_STEP_PPM = 7.5;
// What the greenhouse model's drain leaves after a long burn: the overshoot peaks and falls.
const DRAINING_CO2_PPM = [
  1565, 1567, 1569, 1571, 1572, 1573, 1574, 1575, 1576, 1576, 1577, 1577, 1576,
];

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

function burnerTurnedOff(offAt: Date = TURNED_OFF_AT): DeviceTimes {
  return {
    onAt: new Date(offAt.getTime() - 7 * 60 * MILLISECONDS_PER_SECOND),
    offAt,
    onDelayDuration: 300,
  };
}

function burnerTurnedOn(): DeviceTimes {
  return {
    onAt: new Date(TURNED_OFF_AT.getTime() + 600 * MILLISECONDS_PER_SECOND),
    offAt: TURNED_OFF_AT,
    onDelayDuration: 300,
  };
}

function secondsAfterTurnOff(seconds: number): Date {
  return new Date(TURNED_OFF_AT.getTime() + seconds * MILLISECONDS_PER_SECOND);
}

function climate(
  observedAt: Date,
  values: { co2Ppm?: number | null; temperatureC?: number },
): ClimateSample {
  return {
    temperatureC: values.temperatureC ?? 20,
    co2Ppm: values.co2Ppm === undefined ? 1500 : values.co2Ppm,
    observedAt: observedAt.toISOString(),
    sourceNodeIds: ['elantris'],
    sourceSensorIds: ['elantris/scd4x'],
    decidingSensorIds: ['elantris/scd4x'],
    co2DecidingSensorIds: ['elantris/scd4x'],
  };
}

function input(overrides: Partial<BurnerObservation> = {}): BurnerObservation {
  return {
    zoneSlug: 'greenhouse',
    zoneName: 'Greenhouse',
    config: rulesConfig(),
    minutesSinceMidnightLocal: NOON_MINUTES,
    climate: climate(TURNED_OFF_AT, {}),
    devices: [burnerTurnedOff()],
    otherHeatSources: [],
    ventingSources: [],
    ...overrides,
  };
}

// One observation per sample, every 10 s from `startSeconds` after the off command.
function feedCo2(
  check: StuckOnCheck,
  co2Series: readonly number[],
  startSeconds: number,
  overrides: Partial<BurnerObservation> = {},
): void {
  co2Series.forEach((co2Ppm, index) => {
    const observedAt = secondsAfterTurnOff(
      startSeconds + index * SAMPLE_SPACING_SECONDS,
    );
    check.observe(
      input({ climate: climate(observedAt, { co2Ppm }), ...overrides }),
    );
  });
}

// One night observation per sample, every 10 s from `startSeconds` after the off command, warming 0.06 °C/min.
function feedNightWarming(
  check: StuckOnCheck,
  sampleCount: number,
  startSeconds: number,
  overrides: Partial<BurnerObservation> = {},
): void {
  for (let index = 0; index < sampleCount; index += 1) {
    const observedAt = secondsAfterTurnOff(
      startSeconds + index * SAMPLE_SPACING_SECONDS,
    );
    check.observe(
      input({
        minutesSinceMidnightLocal: TWO_AM_MINUTES,
        climate: climate(observedAt, {
          temperatureC: 4 + index * NIGHT_WARMING_STEP_C,
          co2Ppm: 900 - index,
        }),
        ...overrides,
      }),
    );
  }
}

// Within the SCD4x's repeatability of ±10 ppm.
const CO2_NOISE_PPM = 5;
const TEMPERATURE_NOISE_C = 0.02;
const NIGHT_WARMING_STEP_C = 0.01;

function addAlternatingNoise(
  series: readonly number[],
  noise: number,
): number[] {
  return series.map((value, index) =>
    index % 2 === 0 ? value + noise : value - noise,
  );
}

// Whether the check reports the burner after each sample, fed as feedCo2 does.
function feedCo2NoticingEach(
  check: StuckOnCheck,
  co2Series: readonly number[],
  startSeconds: number,
): boolean[] {
  return co2Series.map((co2Ppm, index) => {
    feedCo2(check, [co2Ppm], startSeconds + index * SAMPLE_SPACING_SECONDS);
    return check.findStuckOnControls().length === 1;
  });
}

function stuckCo2Series(fromPpm: number, sampleCount: number): number[] {
  return Array.from(
    { length: sampleCount },
    (_unused, index) => fromPpm + index * STUCK_CO2_STEP_PPM,
  );
}

const DRAIN_SECONDS = RISE_THRESHOLDS.co2.drainSeconds;
const SAMPLES_PER_WINDOW =
  RISE_THRESHOLDS.co2.windowSeconds / SAMPLE_SPACING_SECONDS + 1;
const NIGHT_SAMPLES_PER_WINDOW =
  RISE_THRESHOLDS.temperature.windowSeconds / SAMPLE_SPACING_SECONDS + 1;

describe('a burner its leader turned off', () => {
  it('is reported, naming co2_generator, when its zone keeps rising after the drain', () => {
    const check = new StuckOnCheck();
    feedCo2(check, stuckCo2Series(1600, SAMPLES_PER_WINDOW), DRAIN_SECONDS);

    expect(check.findStuckOnControls()).toEqual([
      {
        zoneSlug: 'greenhouse',
        zoneName: 'Greenhouse',
        role: DeviceRole.Co2Generator,
        turnedOffAt: TURNED_OFF_AT.toISOString(),
        metric: 'co2',
        risenBy: 45,
      },
    ]);
  });

  it('is not reported while the CO2 already in flight is still reaching the air', () => {
    const check = new StuckOnCheck();
    feedCo2(
      check,
      stuckCo2Series(1500, DRAIN_SECONDS / SAMPLE_SPACING_SECONDS),
      0,
    );

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('starts its window only once the drain is over', () => {
    const check = new StuckOnCheck();
    const series = stuckCo2Series(
      1500,
      DRAIN_SECONDS / SAMPLE_SPACING_SECONDS + 3,
    );
    feedCo2(check, series, 0);

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('is not reported for an overshoot that slows, peaks and falls', () => {
    const check = new StuckOnCheck();
    feedCo2(check, DRAINING_CO2_PPM, DRAIN_SECONDS);

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('is not reported for one high reading', () => {
    const check = new StuckOnCheck();
    const flat = Array.from({ length: SAMPLES_PER_WINDOW }, () => 1550);
    feedCo2(check, [...flat, 1600], DRAIN_SECONDS);

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('is not reported when the rise dipped below where the window started', () => {
    const check = new StuckOnCheck();
    feedCo2(check, [1600, 1590, 1610, 1620, 1630, 1640, 1650], DRAIN_SECONDS);

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('clears once the rise stops', () => {
    const check = new StuckOnCheck();
    const rising = stuckCo2Series(1600, SAMPLES_PER_WINDOW);
    feedCo2(check, rising, DRAIN_SECONDS);
    expect(check.findStuckOnControls()).toHaveLength(1);

    const plateau = Array.from({ length: SAMPLES_PER_WINDOW }, () => 1645);
    feedCo2(
      check,
      plateau,
      DRAIN_SECONDS + SAMPLES_PER_WINDOW * SAMPLE_SPACING_SECONDS,
    );
    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('clears when the burner is commanded on again', () => {
    const check = new StuckOnCheck();
    feedCo2(check, stuckCo2Series(1600, SAMPLES_PER_WINDOW), DRAIN_SECONDS);
    expect(check.findStuckOnControls()).toHaveLength(1);

    check.observe(input({ devices: [burnerTurnedOn()] }));
    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('judges a later off command from its own drain, not the one before', () => {
    const check = new StuckOnCheck();
    feedCo2(check, stuckCo2Series(1600, SAMPLES_PER_WINDOW), DRAIN_SECONDS);
    const laterOffAt = secondsAfterTurnOff(DRAIN_SECONDS + 120);

    check.observe(
      input({
        devices: [burnerTurnedOff(laterOffAt)],
        climate: climate(secondsAfterTurnOff(DRAIN_SECONDS + 130), {
          co2Ppm: 1700,
        }),
      }),
    );
    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('counts a sample the rules tick read again only once', () => {
    const check = new StuckOnCheck();
    const observedAt = secondsAfterTurnOff(DRAIN_SECONDS);
    for (let tick = 0; tick < SAMPLES_PER_WINDOW; tick += 1) {
      check.observe(input({ climate: climate(observedAt, { co2Ppm: 1600 }) }));
    }
    check.observe(
      input({
        climate: climate(secondsAfterTurnOff(DRAIN_SECONDS + 70), {
          co2Ppm: 1650,
        }),
      }),
    );

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('watches temperature by night, when CO2 rises from the plants alone', () => {
    const check = new StuckOnCheck();
    feedNightWarming(
      check,
      NIGHT_SAMPLES_PER_WINDOW,
      RISE_THRESHOLDS.temperature.drainSeconds,
    );

    expect(check.findStuckOnControls()).toEqual([
      expect.objectContaining({ metric: 'temperature', role: 'co2_generator' }),
    ]);
  });

  it('keeps reporting a rise it raised within the watch for as long as it lasts', () => {
    const check = new StuckOnCheck();
    const sampleCount =
      (RISE_THRESHOLDS.co2.watchSeconds - DRAIN_SECONDS) /
        SAMPLE_SPACING_SECONDS +
      SAMPLES_PER_WINDOW;
    feedCo2(check, stuckCo2Series(1600, sampleCount), DRAIN_SECONDS);

    expect(check.findStuckOnControls()).toHaveLength(1);
  });
});

describe('an alarm raised past its watch', () => {
  const CO2_SAMPLES_TO_PAST_WATCH =
    (RISE_THRESHOLDS.co2.watchSeconds - DRAIN_SECONDS) /
      SAMPLE_SPACING_SECONDS +
    SAMPLES_PER_WINDOW;
  const PAST_WATCH_SECONDS =
    DRAIN_SECONDS + CO2_SAMPLES_TO_PAST_WATCH * SAMPLE_SPACING_SECONDS;
  const LAST_STUCK_CO2_PPM =
    1600 + (CO2_SAMPLES_TO_PAST_WATCH - 1) * STUCK_CO2_STEP_PPM;

  function raiseByDayPastWatch(check: StuckOnCheck): void {
    feedCo2(
      check,
      stuckCo2Series(1600, CO2_SAMPLES_TO_PAST_WATCH),
      DRAIN_SECONDS,
    );
    expect(check.findStuckOnControls()).toHaveLength(1);
  }

  it('outlasts a sample with no CO2 while the rise goes on', () => {
    const check = new StuckOnCheck();
    raiseByDayPastWatch(check);

    check.observe(
      input({
        climate: climate(secondsAfterTurnOff(PAST_WATCH_SECONDS), {
          co2Ppm: null,
        }),
      }),
    );
    feedCo2(
      check,
      stuckCo2Series(
        LAST_STUCK_CO2_PPM + 2 * STUCK_CO2_STEP_PPM,
        3 * SAMPLES_PER_WINDOW,
      ),
      PAST_WATCH_SECONDS + SAMPLE_SPACING_SECONDS,
    );

    expect(check.findStuckOnControls()).toEqual([
      expect.objectContaining({ metric: 'co2', role: 'co2_generator' }),
    ]);
  });

  it('outlasts stale sensors', () => {
    const check = new StuckOnCheck();
    raiseByDayPastWatch(check);

    check.observe(input({ climate: undefined }));

    expect(check.findStuckOnControls()).toHaveLength(1);
  });

  it('outlasts the day ending, then reports the night rise', () => {
    const check = new StuckOnCheck();
    raiseByDayPastWatch(check);

    feedNightWarming(check, NIGHT_SAMPLES_PER_WINDOW - 1, PAST_WATCH_SECONDS);
    expect(check.findStuckOnControls()).toEqual([
      expect.objectContaining({ metric: 'co2' }),
    ]);

    feedNightWarming(check, NIGHT_SAMPLES_PER_WINDOW, PAST_WATCH_SECONDS);
    expect(check.findStuckOnControls()).toEqual([
      expect.objectContaining({ metric: 'temperature' }),
    ]);
  });

  it('clears once a whole night window shows no rise after the day ended', () => {
    const check = new StuckOnCheck();
    raiseByDayPastWatch(check);

    for (let index = 0; index < NIGHT_SAMPLES_PER_WINDOW; index += 1) {
      const observedAt = secondsAfterTurnOff(
        PAST_WATCH_SECONDS + index * SAMPLE_SPACING_SECONDS,
      );
      check.observe(
        input({
          minutesSinceMidnightLocal: TWO_AM_MINUTES,
          climate: climate(observedAt, { temperatureC: 4 }),
        }),
      );
    }

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('outlasts other heat switching on at night', () => {
    const check = new StuckOnCheck();
    const nightDrainSeconds = RISE_THRESHOLDS.temperature.drainSeconds;
    feedNightWarming(check, NIGHT_SAMPLES_PER_WINDOW, nightDrainSeconds);
    expect(check.findStuckOnControls()).toHaveLength(1);

    const lightsOnAt = secondsAfterTurnOff(
      RISE_THRESHOLDS.temperature.watchSeconds,
    );
    feedNightWarming(
      check,
      NIGHT_SAMPLES_PER_WINDOW,
      RISE_THRESHOLDS.temperature.watchSeconds,
      {
        otherHeatSources: [
          { onAt: lightsOnAt, offAt: null, onDelayDuration: 0 },
        ],
      },
    );

    expect(check.findStuckOnControls()).toEqual([
      expect.objectContaining({ metric: 'temperature' }),
    ]);
  });

  it('outlasts sensor noise on a burner still stuck by day', () => {
    const check = new StuckOnCheck();
    const sampleCount =
      (2 * RISE_THRESHOLDS.co2.watchSeconds) / SAMPLE_SPACING_SECONDS;
    const noisyStuckSeries = addAlternatingNoise(
      stuckCo2Series(1600, sampleCount),
      CO2_NOISE_PPM,
    ).map(Math.round);

    const raisedAfterWatch = feedCo2NoticingEach(
      check,
      noisyStuckSeries,
      DRAIN_SECONDS,
    ).slice(CO2_SAMPLES_TO_PAST_WATCH);

    expect(raisedAfterWatch).not.toContain(false);
  });

  it('outlasts sensor noise on a burner still stuck by night', () => {
    const check = new StuckOnCheck();
    const nightDrainSeconds = RISE_THRESHOLDS.temperature.drainSeconds;
    const sampleCount =
      (2 * RISE_THRESHOLDS.temperature.watchSeconds) / SAMPLE_SPACING_SECONDS;
    const noisyWarming = addAlternatingNoise(
      Array.from(
        { length: sampleCount },
        (_unused, index) => 4 + index * NIGHT_WARMING_STEP_C,
      ),
      TEMPERATURE_NOISE_C,
    );

    const raisedEachSample = noisyWarming.map((temperatureC, index) => {
      check.observe(
        input({
          minutesSinceMidnightLocal: TWO_AM_MINUTES,
          climate: climate(
            secondsAfterTurnOff(
              nightDrainSeconds + index * SAMPLE_SPACING_SECONDS,
            ),
            { temperatureC },
          ),
        }),
      );
      return check.findStuckOnControls().length === 1;
    });

    expect(raisedEachSample.slice(NIGHT_SAMPLES_PER_WINDOW)).not.toContain(
      false,
    );
  });

  it('clears once a noisy reading levels off', () => {
    const check = new StuckOnCheck();
    raiseByDayPastWatch(check);

    const noisyPlateau = addAlternatingNoise(
      Array.from({ length: SAMPLES_PER_WINDOW }, () => LAST_STUCK_CO2_PPM),
      CO2_NOISE_PPM,
    );
    feedCo2(check, noisyPlateau, PAST_WATCH_SECONDS);

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('clears on a new off command', () => {
    const check = new StuckOnCheck();
    raiseByDayPastWatch(check);
    const laterOffAt = secondsAfterTurnOff(PAST_WATCH_SECONDS);

    check.observe(
      input({
        devices: [burnerTurnedOff(laterOffAt)],
        climate: undefined,
      }),
    );

    expect(check.findStuckOnControls()).toEqual([]);
  });
});

describe('a night rise with another cause', () => {
  const NIGHT_DRAIN_SECONDS = RISE_THRESHOLDS.temperature.drainSeconds;

  it('raises nothing once the watch after the off command is over', () => {
    const check = new StuckOnCheck();
    feedNightWarming(
      check,
      NIGHT_SAMPLES_PER_WINDOW,
      RISE_THRESHOLDS.temperature.watchSeconds,
    );

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it.each<[string, DeviceTimes]>([
    [
      'the lights are on',
      { onAt: TURNED_OFF_AT, offAt: null, onDelayDuration: 0 },
    ],
    [
      'a heater was turned off moments ago',
      {
        onAt: TURNED_OFF_AT,
        offAt: secondsAfterTurnOff(NIGHT_DRAIN_SECONDS),
        onDelayDuration: 0,
      },
    ],
  ])('raises nothing while %s', (_label, otherHeatSource) => {
    const check = new StuckOnCheck();
    feedNightWarming(check, NIGHT_SAMPLES_PER_WINDOW, NIGHT_DRAIN_SECONDS, {
      otherHeatSources: [otherHeatSource],
    });

    expect(check.findStuckOnControls()).toEqual([]);
  });
});

describe('a burner the check does not watch', () => {
  it.each<[string, Partial<BurnerObservation>]>([
    [
      'a zone that does not own the role',
      { config: rulesConfig({ enabledRoles: [] }) },
    ],
    ['a role with no device', { devices: [] }],
    [
      'a burner never turned off',
      { devices: [{ onAt: null, offAt: null, onDelayDuration: 300 }] },
    ],
    [
      'a burner one of whose devices is still on',
      { devices: [burnerTurnedOff(), burnerTurnedOn()] },
    ],
    ['stale sensors', { climate: undefined }],
  ])('raises nothing for %s', (_label, overrides) => {
    const check = new StuckOnCheck();
    feedCo2(
      check,
      stuckCo2Series(1600, SAMPLES_PER_WINDOW),
      DRAIN_SECONDS,
      overrides,
    );

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('raises nothing by day while CO2 is unknown', () => {
    const check = new StuckOnCheck();
    for (let index = 0; index < SAMPLES_PER_WINDOW; index += 1) {
      const observedAt = secondsAfterTurnOff(
        DRAIN_SECONDS + index * SAMPLE_SPACING_SECONDS,
      );
      check.observe(input({ climate: climate(observedAt, { co2Ppm: null }) }));
    }

    expect(check.findStuckOnControls()).toEqual([]);
  });

  it('forgets a zone that no longer exists', () => {
    const check = new StuckOnCheck();
    feedCo2(check, stuckCo2Series(1600, SAMPLES_PER_WINDOW), DRAIN_SECONDS);

    check.forgetZonesOtherThan(['shed']);
    expect(check.findStuckOnControls()).toEqual([]);
  });
});

// docs/Safety.md layer 3: alarm and surface it, never cut anything.
describe('what the check can reach', () => {
  it('is built from nothing, so it has no way to command a device', () => {
    expect(StuckOnCheck.length).toBe(0);
  });
});

describe('measureSustainedRise', () => {
  it(`needs ${MINIMUM_WINDOW_SAMPLES} samples across the window`, () => {
    const thresholds = RISE_THRESHOLDS.co2;
    const samples = [
      { observedAt: secondsAfterTurnOff(0), value: 1600 },
      { observedAt: secondsAfterTurnOff(30), value: 1625 },
      { observedAt: secondsAfterTurnOff(60), value: 1650 },
    ];

    expect(measureSustainedRise(samples, thresholds)).toBeNull();
  });
});

describe('measureRiseKeepingAlarm', () => {
  const thresholds = RISE_THRESHOLDS.co2;

  function windowOf(values: readonly number[]) {
    return values.map((value, index) => ({
      observedAt: secondsAfterTurnOff(index * SAMPLE_SPACING_SECONDS),
      value,
    }));
  }

  it('keeps a stuck rise whose newest reading came in low', () => {
    const rising = stuckCo2Series(1600, SAMPLES_PER_WINDOW);
    const lowNewest = [...rising.slice(0, -1), rising[rising.length - 1] - 30];

    expect(
      measureRiseKeepingAlarm(windowOf(lowNewest), thresholds),
    ).not.toBeNull();
  });

  it('lets go of a window that rises well short of the minimum', () => {
    const slowRise = Array.from(
      { length: SAMPLES_PER_WINDOW },
      (_unused, index) => 1600 + index,
    );

    expect(measureRiseKeepingAlarm(windowOf(slowRise), thresholds)).toBeNull();
  });
});

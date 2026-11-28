import type { RelayState } from '@tempestas/domain';
import { MILLISECONDS_PER_MINUTE } from '../common/time-units';
import type { Span } from '../devices/relay-spans';
import type { HeldBucketRow } from '../readings/readings.service';
import {
  summariseZoneCo2Enrichment,
  type ZoneCo2EnrichmentInput,
} from './co2-enrichment';

const DAY_FROM = new Date('2026-11-24T14:30:00Z');
const DAY_TO = new Date('2026-11-25T02:30:00Z');
const FULL_BUCKET_MS = 5 * MILLISECONDS_PER_MINUTE;
const GENERATOR_ID = 'burner';
const SECOND_GENERATOR_ID = 'second-burner';
const EXHAUST_FAN_ID = 'fan';

function minutesIntoDay(minutes: number): number {
  return DAY_FROM.getTime() + minutes * MILLISECONDS_PER_MINUTE;
}

function bucket(
  minutes: number,
  co2Ppm: number,
  overrides: Partial<HeldBucketRow> = {},
): HeldBucketRow {
  return {
    nodeId: 'elantris',
    sensorId: 'scd41',
    at: new Date(minutesIntoDay(minutes)),
    average: co2Ppm,
    heldMs: FULL_BUCKET_MS,
    ...overrides,
  };
}

function span(
  deviceId: string,
  state: RelayState,
  fromMinutes: number,
  toMinutes: number,
): Span {
  return {
    deviceId,
    state,
    fromMs: minutesIntoDay(fromMinutes),
    toMs: minutesIntoDay(toMinutes),
    ending: 'transition',
  };
}

function summarise(overrides: Partial<ZoneCo2EnrichmentInput> = {}) {
  return summariseZoneCo2Enrichment({
    zone: {
      id: 'greenhouse-zone',
      slug: 'greenhouse',
      displayName: 'Greenhouse',
      timezone: 'America/Vancouver',
      nodeIds: ['elantris'],
    },
    targetPpm: 1400,
    sensorSource: 'mean',
    days: [{ from: DAY_FROM, to: DAY_TO, inProgress: false }],
    co2Buckets: [],
    generatorSpansByDevice: [],
    exhaustFanSpansByDevice: null,
    ...overrides,
  });
}

describe('summariseZoneCo2Enrichment', () => {
  it('describes the zone, its target and the source it reads', () => {
    const zone = summarise();
    expect(zone).toMatchObject({
      zoneSlug: 'greenhouse',
      targetPpm: 1400,
      sensorSource: 'mean',
      hasExhaustFan: false,
    });
    expect(zone.days[0]).toMatchObject({
      from: DAY_FROM.toISOString(),
      to: DAY_TO.toISOString(),
      inProgress: false,
    });
  });

  it('averages the CO2 by how long each reading held, and counts hours below the target', () => {
    const [day] = summarise({
      co2Buckets: [
        bucket(0, 1000),
        bucket(5, 1600),
        bucket(10, 1400, { heldMs: FULL_BUCKET_MS / 2 }),
      ],
    }).days;
    expect(day.averageCo2Ppm).toBe(1320);
    expect(day.hoursWithReadings).toBeCloseTo(12.5 / 60, 2);
    expect(day.hoursBelowTarget).toBeCloseTo(5 / 60, 2);
  });

  it('reads each stretch by the rule’s source, and skips a stretch its source did not report', () => {
    const [day] = summarise({
      sensorSource: 'node:braize',
      co2Buckets: [
        bucket(0, 900),
        bucket(0, 1500, { nodeId: 'braize', heldMs: FULL_BUCKET_MS / 5 }),
        bucket(5, 900),
      ],
    }).days;
    expect(day.averageCo2Ppm).toBe(1500);
    expect(day.hoursWithReadings).toBeCloseTo(1 / 60, 2);
    expect(day.hoursBelowTarget).toBe(0);
  });

  it('has no average and no hours without readings', () => {
    const [day] = summarise().days;
    expect(day.averageCo2Ppm).toBeNull();
    expect(day.hoursWithReadings).toBe(0);
    expect(day.hoursBelowTarget).toBe(0);
  });

  it('has no hours below for a zone with no target', () => {
    const [day] = summarise({
      targetPpm: null,
      co2Buckets: [bucket(0, 500)],
    }).days;
    expect(day.averageCo2Ppm).toBe(500);
    expect(day.hoursBelowTarget).toBeNull();
  });

  it('leaves a stretch outside the day out of it', () => {
    const [day] = summarise({ co2Buckets: [bucket(-5, 500)] }).days;
    expect(day.averageCo2Ppm).toBeNull();
  });

  it("counts the generator's hours on within the day, and the rest not known off as unknown", () => {
    const [day] = summarise({
      generatorSpansByDevice: [
        [
          span(GENERATOR_ID, 'on', -60, 60),
          span(GENERATOR_ID, 'off', 60, 600),
          span(GENERATOR_ID, 'unknown', 600, 660),
        ],
      ],
    }).days;
    expect(day.generator).toEqual({ hoursOn: 1, hoursUnknown: 2 });
  });

  it('counts the exhaust fan only while the generator was on', () => {
    const zone = summarise({
      generatorSpansByDevice: [
        [span(GENERATOR_ID, 'on', 0, 120), span(GENERATOR_ID, 'off', 120, 720)],
      ],
      exhaustFanSpansByDevice: [
        [
          span(EXHAUST_FAN_ID, 'off', 0, 30),
          span(EXHAUST_FAN_ID, 'on', 30, 60),
          span(EXHAUST_FAN_ID, 'off', 60, 90),
          span(EXHAUST_FAN_ID, 'on', 200, 300),
        ],
      ],
    });
    expect(zone.hasExhaustFan).toBe(true);
    expect(zone.days[0].exhaustWhileGeneratorOn).toEqual({
      hoursOn: 0.5,
      hoursUnknown: 0.5,
    });
  });

  it('has no exhaust hours for a zone without an exhaust fan', () => {
    const [day] = summarise({
      generatorSpansByDevice: [[span(GENERATOR_ID, 'on', 0, 60)]],
    }).days;
    expect(day.exhaustWhileGeneratorOn).toBeNull();
  });

  it('counts two generators running together once', () => {
    const [day] = summarise({
      generatorSpansByDevice: [
        [span(GENERATOR_ID, 'on', 0, 60), span(GENERATOR_ID, 'off', 60, 720)],
        [
          span(SECOND_GENERATOR_ID, 'on', 30, 90),
          span(SECOND_GENERATOR_ID, 'off', 90, 720),
        ],
      ],
    }).days;
    expect(day.generator).toEqual({ hoursOn: 1.5, hoursUnknown: 0 });
  });

  it('leaves a stretch unknown when one generator is off and another has no history', () => {
    const [day] = summarise({
      generatorSpansByDevice: [[span(GENERATOR_ID, 'off', 0, 720)], []],
    }).days;
    expect(day.generator).toEqual({ hoursOn: 0, hoursUnknown: 12 });
  });

  it('leaves a stretch unknown when one generator is off and another is unknown', () => {
    const [day] = summarise({
      generatorSpansByDevice: [
        [span(GENERATOR_ID, 'off', 0, 720)],
        [
          span(SECOND_GENERATOR_ID, 'off', 0, 600),
          span(SECOND_GENERATOR_ID, 'unknown', 600, 720),
        ],
      ],
    }).days;
    expect(day.generator).toEqual({ hoursOn: 0, hoursUnknown: 2 });
  });
});

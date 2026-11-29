import type { Co2EnrichmentDay, ZoneCo2Enrichment } from '@tempestas/domain';
import {
  buildEnrichmentDayRows,
  describeTarget,
  summariseEnrichment,
} from './co2-enrichment-rows';

function enrichmentDay(
  overrides: Partial<Co2EnrichmentDay> = {},
): Co2EnrichmentDay {
  return {
    from: '2026-11-24T14:30:00.000Z',
    to: '2026-11-25T02:30:00.000Z',
    inProgress: false,
    averageCo2Ppm: 1250,
    hoursWithReadings: 9,
    hoursBelowTarget: 6,
    generator: { hoursOn: 4, hoursUnknown: 0 },
    exhaustWhileGeneratorOn: { hoursOn: 1.5, hoursUnknown: 0 },
    ...overrides,
  };
}

function greenhouse(
  overrides: Partial<ZoneCo2Enrichment> = {},
): ZoneCo2Enrichment {
  return {
    zoneId: 'greenhouse-zone',
    zoneSlug: 'greenhouse',
    zoneName: 'Greenhouse',
    timezone: 'America/Vancouver',
    nodeIds: ['elantris'],
    targetPpm: 1400,
    sensorSource: 'node:elantris',
    hasExhaustFan: true,
    days: [enrichmentDay()],
    ...overrides,
  };
}

describe('buildEnrichmentDayRows', () => {
  it("labels each day in the zone's timezone and formats its figures", () => {
    expect(buildEnrichmentDayRows(greenhouse())).toEqual([
      {
        from: '2026-11-24T14:30:00.000Z',
        label: 'Tue 24 Nov',
        averageCo2: '1250 ppm',
        belowTarget: '6.0 h',
        generatorOn: '4.0 h',
        exhaustWhileGeneratorOn: '1.5 h',
        withoutReadings: '25%',
      },
    ]);
  });

  it('marks today, and shows unknown hours apart from hours on', () => {
    const [row] = buildEnrichmentDayRows(
      greenhouse({
        days: [
          enrichmentDay({
            inProgress: true,
            generator: { hoursOn: 2, hoursUnknown: 0.5 },
          }),
        ],
      }),
    );
    expect(row.label).toBe('Tue 24 Nov (today)');
    expect(row.generatorOn).toBe('2.0 h (0.5 h unknown)');
  });

  it('leaves the cells empty that the zone has nothing for', () => {
    const [row] = buildEnrichmentDayRows(
      greenhouse({
        targetPpm: null,
        hasExhaustFan: false,
        days: [
          enrichmentDay({
            averageCo2Ppm: null,
            hoursWithReadings: 0,
            hoursBelowTarget: null,
            exhaustWhileGeneratorOn: null,
          }),
        ],
      }),
    );
    expect(row).toMatchObject({
      averageCo2: '—',
      belowTarget: '—',
      exhaustWhileGeneratorOn: '—',
      withoutReadings: '100%',
    });
  });
});

describe('describeTarget', () => {
  it("names the burner rule's on-setpoint and where it reads CO₂", () => {
    expect(describeTarget(greenhouse())).toBe(
      "Target: the CO₂ generator's 1400 ppm on-setpoint, read from the probes on elantris.",
    );
  });

  it('says there is no target without a co2-burner rule', () => {
    expect(describeTarget(greenhouse({ targetPpm: null }))).toBe(
      'No target: no co2-burner rule here. CO₂ is read from the probes on elantris.',
    );
  });
});

describe('summariseEnrichment', () => {
  it('averages over the read hours of every day, with the share below the target', () => {
    const zone = greenhouse({
      days: [
        enrichmentDay({
          averageCo2Ppm: 1500,
          hoursWithReadings: 3,
          hoursBelowTarget: 0,
        }),
        enrichmentDay({
          averageCo2Ppm: 1100,
          hoursWithReadings: 1,
          hoursBelowTarget: 1,
        }),
      ],
    });
    expect(summariseEnrichment(zone)).toEqual([
      'Average 1400 ppm by day, 25% of read hours below the target.',
      'Generator on 8.0 h, with the exhaust fan running for 3.0 h of it.',
    ]);
  });

  it('gives only the average without a target, and says when there is no exhaust fan', () => {
    const zone = greenhouse({
      targetPpm: null,
      hasExhaustFan: false,
      days: [
        enrichmentDay({
          hoursBelowTarget: null,
          exhaustWhileGeneratorOn: null,
        }),
      ],
    });
    expect(summariseEnrichment(zone)).toEqual([
      'Average 1250 ppm by day.',
      'Generator on 4.0 h; no exhaust fan in this zone.',
    ]);
  });

  it('gives the unknown hours of the generator and the exhaust fan apart from their hours on', () => {
    const zone = greenhouse({
      days: [
        enrichmentDay({
          generator: { hoursOn: 4, hoursUnknown: 1 },
          exhaustWhileGeneratorOn: { hoursOn: 0, hoursUnknown: 4 },
        }),
        enrichmentDay({
          generator: { hoursOn: 2, hoursUnknown: 0 },
          exhaustWhileGeneratorOn: { hoursOn: 0, hoursUnknown: 2 },
        }),
      ],
    });
    expect(summariseEnrichment(zone)[1]).toBe(
      'Generator on 6.0 h (1.0 h unknown), with the exhaust fan running for 0.0 h (6.0 h unknown) of it.',
    );
  });

  it('says so when no day had CO₂ readings', () => {
    const zone = greenhouse({
      days: [enrichmentDay({ averageCo2Ppm: null, hoursWithReadings: 0 })],
    });
    expect(summariseEnrichment(zone)[0]).toBe(
      'No CO₂ readings in any of these days.',
    );
  });
});

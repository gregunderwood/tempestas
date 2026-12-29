import { CalibrationWarningKind } from '@tempestas/domain';
import {
  FEWEST_SAMPLES,
  proposeOffsets,
  type SensorWindow,
  type TimedValue,
} from './calibration-proposal';

const FROM = new Date('2026-12-21T12:00:00Z');
const TO = new Date('2026-12-21T12:02:00Z');
const SAMPLE_SECONDS = 10;
const SAMPLES_IN_WINDOW = 12;

function samplesFrom(valueAt: (index: number) => number): TimedValue[] {
  return Array.from({ length: SAMPLES_IN_WINDOW }, (_unused, index) => ({
    at: new Date(FROM.getTime() + (index + 1) * SAMPLE_SECONDS * 1000 - 5000),
    value: valueAt(index),
  }));
}

function steady(value: number): TimedValue[] {
  return samplesFrom(() => value);
}

function sensorWindow(
  sensorId: string,
  samples: TimedValue[],
  currentOffset: number | null = null,
): SensorWindow {
  return { nodeId: 'patji', sensorId, samples, currentOffset };
}

// patji's three probes in one glass of water on 2026-12-21.
const GLASS_OF_WATER = [
  sensorWindow('pipes', steady(13.125)),
  sensorWindow('air-1', steady(12.75)),
  sensorWindow('air-2', steady(13.375)),
];

function propose(
  windows: SensorWindow[],
  reference: 'mean' | { nodeId: string; sensorId: string } = 'mean',
) {
  return proposeOffsets({
    metric: 'temperature',
    reference,
    windows,
    from: FROM,
    to: TO,
  });
}

describe('proposeOffsets', () => {
  it('moves every sensor onto the mean of them all', () => {
    const proposal = propose(GLASS_OF_WATER);

    expect(proposal.referenceValue).toBe(13.083);
    expect(
      proposal.sensors.map((sensor) => [
        sensor.sensorId,
        sensor.proposedOffset,
      ]),
    ).toEqual([
      ['pipes', -0.04],
      ['air-1', 0.33],
      ['air-2', -0.29],
    ]);
  });

  it('moves every sensor onto a trusted one, which keeps its own offset', () => {
    const proposal = propose(GLASS_OF_WATER, {
      nodeId: 'patji',
      sensorId: 'pipes',
    });

    expect(proposal.referenceValue).toBe(13.125);
    expect(proposal.sensors.map((sensor) => sensor.proposedOffset)).toEqual([
      0, 0.38, -0.25,
    ]);
  });

  it('counts the trusted sensor at its corrected value', () => {
    const proposal = propose(
      [
        sensorWindow('pipes', steady(13), 0.2),
        sensorWindow('air-1', steady(12.5)),
      ],
      { nodeId: 'patji', sensorId: 'pipes' },
    );

    expect(proposal.referenceValue).toBe(13.2);
    expect(proposal.sensors.map((sensor) => sensor.proposedOffset)).toEqual([
      0.2, 0.7,
    ]);
  });

  it('averages from raw values, whatever offset a sensor has now', () => {
    const proposal = propose([
      sensorWindow('pipes', steady(13), 5),
      sensorWindow('air-1', steady(12)),
    ]);

    expect(proposal.sensors.map((sensor) => sensor.proposedOffset)).toEqual([
      -0.5, 0.5,
    ]);
    expect(proposal.sensors[0]).toEqual(
      expect.objectContaining({
        rawMean: 13,
        currentOffset: 5,
        sampleCount: 12,
      }),
    );
  });

  it('rounds an offset to the precision its metric is read at', () => {
    const proposal = proposeOffsets({
      metric: 'co2',
      reference: 'mean',
      windows: [sensorWindow('a', steady(800)), sensorWindow('b', steady(810))],
      from: FROM,
      to: TO,
    });

    expect(proposal.sensors.map((sensor) => sensor.proposedOffset)).toEqual([
      5, -5,
    ]);
  });

  it('warns of nothing for sensors that hold steady together', () => {
    const proposal = propose(GLASS_OF_WATER);
    expect(proposal.sensors.flatMap((sensor) => sensor.warnings)).toEqual([]);
  });

  // The water warmed 0.06 °C a minute while the gaps held: that is a good calibration, not a settling one.
  it('does not take a medium warming as a whole for a sensor settling', () => {
    const warming = (start: number) =>
      samplesFrom((index) => start + index * 0.01);
    const proposal = propose([
      sensorWindow('pipes', warming(13.125)),
      sensorWindow('air-1', warming(12.75)),
    ]);

    expect(proposal.sensors.flatMap((sensor) => sensor.warnings)).toEqual([]);
  });

  it('warns that a sensor whose gap keeps moving may still be settling', () => {
    const proposal = propose([
      sensorWindow('pipes', steady(13)),
      sensorWindow(
        'air-1',
        samplesFrom((index) => 12 + index * 0.05),
      ),
    ]);

    expect(proposal.sensors[1].warnings.map((warning) => warning.kind)).toEqual(
      [CalibrationWarningKind.Settling],
    );
  });

  it('warns that a sensor scattering from reading to reading is noisy', () => {
    const proposal = propose([
      sensorWindow('pipes', steady(13)),
      sensorWindow(
        'air-1',
        samplesFrom((index) => (index % 2 === 0 ? 12.5 : 13.5)),
      ),
    ]);

    expect(proposal.sensors[1].warnings.map((warning) => warning.kind)).toEqual(
      [CalibrationWarningKind.Noisy],
    );
    expect(proposal.sensors[0].warnings).toEqual([]);
  });

  it('warns when too few readings arrived to judge the sensor', () => {
    const proposal = propose([
      sensorWindow('pipes', steady(13)),
      sensorWindow('air-1', steady(12.5).slice(-(FEWEST_SAMPLES - 1))),
    ]);

    expect(proposal.sensors[1].warnings.map((warning) => warning.kind)).toEqual(
      [CalibrationWarningKind.FewSamples],
    );
  });

  it('warns of an offset beyond its limit, which cannot be confirmed', () => {
    const proposal = propose([
      sensorWindow('pipes', steady(25)),
      sensorWindow('air-1', steady(12)),
    ]);

    expect(
      proposal.sensors.map((sensor) =>
        sensor.warnings.map((warning) => warning.kind),
      ),
    ).toEqual([
      [CalibrationWarningKind.BeyondLimit],
      [CalibrationWarningKind.BeyondLimit],
    ]);
  });
});

import {
  CALIBRATION_OFFSET_DECIMALS,
  CALIBRATION_OFFSET_LIMITS,
  CalibrationWarningKind,
  GAUGE_METRICS,
  type CalibrationReference,
  type CalibrationWarning,
  type MetricKey,
  type ProposedOffset,
  type SensorAddress,
} from '@tempestas/domain';
import { roundTo } from '../common/rounding';

/** Reading to reading scatter beyond these is a sensor too noisy to calibrate from a few minutes. */
export const NOISE_LIMITS: Readonly<Record<MetricKey, number>> = {
  temperature: 0.2,
  humidity: 2,
  co2: 20,
};

/** A gap to the reference that moves this much between the window's halves is a sensor still settling. */
export const SETTLING_LIMITS: Readonly<Record<MetricKey, number>> = {
  temperature: 0.1,
  humidity: 1,
  co2: 15,
};

/** Fewer readings than this cannot show whether a sensor is noisy or settling. */
export const FEWEST_SAMPLES = 3;

const MEAN_DECIMALS = 3;

export interface TimedValue {
  at: Date;
  value: number;
}

export interface SensorWindow extends SensorAddress {
  /** Raw values, oldest first. */
  samples: TimedValue[];
  currentOffset: number | null;
}

export interface ProposalInputs {
  metric: MetricKey;
  reference: CalibrationReference;
  windows: SensorWindow[];
  from: Date;
  to: Date;
}

export interface ProposedOffsets {
  referenceValue: number;
  sensors: ProposedOffset[];
}

// Every window holds at least one sample, and the reference sensor is one of them: the service checks both first.
export function proposeOffsets(inputs: ProposalInputs): ProposedOffsets {
  const { metric, reference, windows } = inputs;
  const rawMeans = windows.map((window) => averageSamples(window.samples));
  const referenceValue = findReferenceValue(reference, windows, rawMeans);
  const drifts = measureGapDrifts(inputs);

  return {
    referenceValue: roundTo(referenceValue, MEAN_DECIMALS),
    sensors: windows.map((window, position) => {
      const proposedOffset = roundTo(
        referenceValue - rawMeans[position],
        CALIBRATION_OFFSET_DECIMALS[metric],
      );
      return {
        nodeId: window.nodeId,
        sensorId: window.sensorId,
        sampleCount: window.samples.length,
        rawMean: roundTo(rawMeans[position], MEAN_DECIMALS),
        currentOffset: window.currentOffset,
        proposedOffset,
        warnings: listWarnings(
          metric,
          window,
          proposedOffset,
          drifts[position],
        ),
      };
    }),
  };
}

export function isSameSensor(
  first: SensorAddress,
  second: SensorAddress,
): boolean {
  return first.nodeId === second.nodeId && first.sensorId === second.sensorId;
}

// A trusted sensor's own confirmed offset still applies: it is what makes it trusted.
function findReferenceValue(
  reference: CalibrationReference,
  windows: readonly SensorWindow[],
  means: readonly number[],
): number {
  if (reference === 'mean') return averageValues(means);
  const position = windows.findIndex((window) =>
    isSameSensor(window, reference),
  );
  return means[position] + (windows[position].currentOffset ?? 0);
}

// Compared between the halves, so a medium warming as a whole moves every sensor alike and warns nobody.
function measureGapDrifts(inputs: ProposalInputs): (number | null)[] {
  const midpoint = (inputs.from.getTime() + inputs.to.getTime()) / 2;
  const earlyWindows = inputs.windows.map((window) =>
    keepSamples(window, (sample) => sample.at.getTime() < midpoint),
  );
  const lateWindows = inputs.windows.map((window) =>
    keepSamples(window, (sample) => sample.at.getTime() >= midpoint),
  );
  const isEveryHalfFilled = [...earlyWindows, ...lateWindows].every(
    (window) => window.samples.length > 0,
  );
  if (!isEveryHalfFilled) return inputs.windows.map(() => null);

  const earlyGaps = measureGaps(inputs.reference, earlyWindows);
  const lateGaps = measureGaps(inputs.reference, lateWindows);
  return lateGaps.map((lateGap, position) => lateGap - earlyGaps[position]);
}

function measureGaps(
  reference: CalibrationReference,
  windows: readonly SensorWindow[],
): number[] {
  const means = windows.map((window) => averageSamples(window.samples));
  const referenceValue = findReferenceValue(reference, windows, means);
  return means.map((mean) => mean - referenceValue);
}

function keepSamples(
  window: SensorWindow,
  isKept: (sample: TimedValue) => boolean,
): SensorWindow {
  return { ...window, samples: window.samples.filter(isKept) };
}

function listWarnings(
  metric: MetricKey,
  window: SensorWindow,
  proposedOffset: number,
  gapDrift: number | null,
): CalibrationWarning[] {
  const unit = GAUGE_METRICS[metric].unit;
  const warnings: CalibrationWarning[] = [];
  if (window.samples.length < FEWEST_SAMPLES) {
    warnings.push({
      kind: CalibrationWarningKind.FewSamples,
      message: `Only ${window.samples.length} readings in the window, too few to tell noise or settling apart.`,
    });
  }
  const scatter = measureScatter(window.samples);
  if (scatter > NOISE_LIMITS[metric]) {
    warnings.push({
      kind: CalibrationWarningKind.Noisy,
      message: `Readings scatter by ${formatAmount(scatter, metric)} ${unit} from one to the next, over the ${NOISE_LIMITS[metric]} ${unit} a steady sensor stays within.`,
    });
  }
  if (gapDrift !== null && Math.abs(gapDrift) > SETTLING_LIMITS[metric]) {
    warnings.push({
      kind: CalibrationWarningKind.Settling,
      message: `Its gap to the reference moved ${formatAmount(gapDrift, metric)} ${unit} across the window, so it may still be settling into the medium.`,
    });
  }
  if (Math.abs(proposedOffset) > CALIBRATION_OFFSET_LIMITS[metric]) {
    warnings.push({
      kind: CalibrationWarningKind.BeyondLimit,
      message: `An offset of ${proposedOffset} ${unit} is beyond the ${CALIBRATION_OFFSET_LIMITS[metric]} ${unit} limit, which points to a faulty sensor; it cannot be confirmed.`,
    });
  }
  return warnings;
}

// From successive differences, so a medium drifting slowly does not read as noise.
function measureScatter(samples: readonly TimedValue[]): number {
  if (samples.length < 2) return 0;
  const squaredSteps = samples
    .slice(1)
    .map((sample, position) => (sample.value - samples[position].value) ** 2);
  return Math.sqrt(averageValues(squaredSteps) / 2);
}

function formatAmount(amount: number, metric: MetricKey): string {
  return String(roundTo(amount, CALIBRATION_OFFSET_DECIMALS[metric] + 1));
}

function averageSamples(samples: readonly TimedValue[]): number {
  return averageValues(samples.map((sample) => sample.value));
}

function averageValues(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

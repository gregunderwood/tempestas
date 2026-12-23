import type { MetricKey, NodeId } from '../nodes/node.model';

/** How an offset came to be: averaged against other sensors in one medium, or measured some other way and typed in. */
export enum CalibrationMethod {
  SameMedium = 'same-medium',
  ByHand = 'by-hand',
}

/** An offset beyond these points to a faulty sensor rather than one out of calibration, so the server refuses it. */
export const CALIBRATION_OFFSET_LIMITS: Readonly<Record<MetricKey, number>> = {
  temperature: 5,
  humidity: 15,
  co2: 200,
};

export const CALIBRATED_METRICS: readonly MetricKey[] = [
  'temperature',
  'humidity',
  'co2',
];

export function isCalibratedMetric(candidate: string): candidate is MetricKey {
  return (CALIBRATED_METRICS as readonly string[]).includes(candidate);
}

/** Offsets are kept to the precision each metric is read at. */
export const CALIBRATION_OFFSET_DECIMALS: Readonly<Record<MetricKey, number>> =
  {
    temperature: 2,
    humidity: 1,
    co2: 0,
  };

/** One sensor alone has nothing to be compared with. */
export const FEWEST_SENSORS_IN_A_MEDIUM = 2;

/** Long enough to average out a sensor's noise; short enough that the medium barely moves. */
export const CALIBRATION_WINDOW_MINUTES = {
  shortest: 1,
  longest: 30,
} as const;

export interface SensorAddress {
  /** The node's slug, as everywhere on the wire. */
  nodeId: NodeId;
  sensorId: string;
}

/** Added to every raw reading of its metric from that sensor, from the next reading on. */
export interface SensorCalibration extends SensorAddress {
  metric: MetricKey;
  offset: number;
  method: CalibrationMethod;
  /** ISO-8601. */
  setAt: string;
}

/** One entry of the log every set and clear writes. A null offset is none. */
export interface CalibrationChange extends SensorAddress {
  metric: MetricKey;
  oldOffset: number | null;
  newOffset: number | null;
  method: CalibrationMethod;
  /** ISO-8601. */
  changedAt: string;
}

/** The mean of every sensor in the medium, or one sensor trusted as right. */
export type CalibrationReference = 'mean' | SensorAddress;

export interface CalibrationProposalRequest {
  metric: MetricKey;
  /** The raw readings of the last this many minutes are averaged. */
  windowMinutes: number;
  reference: CalibrationReference;
  sensors: SensorAddress[];
}

export enum CalibrationWarningKind {
  Noisy = 'noisy',
  Settling = 'settling',
  FewSamples = 'few-samples',
  BeyondLimit = 'beyond-limit',
}

export interface CalibrationWarning {
  kind: CalibrationWarningKind;
  message: string;
}

export interface ProposedOffset extends SensorAddress {
  sampleCount: number;
  /** The mean of the sensor's raw readings over the window, before any offset. */
  rawMean: number;
  currentOffset: number | null;
  proposedOffset: number;
  warnings: CalibrationWarning[];
}

export interface CalibrationProposal {
  metric: MetricKey;
  windowMinutes: number;
  reference: CalibrationReference;
  /** ISO-8601, the window averaged. */
  from: string;
  to: string;
  /** What every sensor should have read, by the reference. */
  referenceValue: number;
  sensors: ProposedOffset[];
}

export interface ConfirmedOffset extends SensorAddress {
  offset: number;
}

export interface ConfirmCalibrationsRequest {
  metric: MetricKey;
  offsets: ConfirmedOffset[];
}

export interface SetCalibrationRequest {
  offset: number;
}

/** Every calibration as it now stands, so a page never has to merge a change into what it fetched. */
export interface CalibrationsChanged {
  calibrations: SensorCalibration[];
  changes: CalibrationChange[];
}

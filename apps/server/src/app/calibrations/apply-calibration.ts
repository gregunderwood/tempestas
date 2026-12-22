import type { MetricKey } from '@tempestas/domain';
import { roundTo } from '../common/rounding';

export type MetricOffsets = Partial<Record<MetricKey, number>>;

export interface MeasuredValues {
  temperature: number;
  humidity: number | null;
  co2: number | null;
}

export const NO_OFFSETS: MetricOffsets = {};

const LOWEST_HUMIDITY_PCT = 0;
const HIGHEST_HUMIDITY_PCT = 100;
const LOWEST_CO2_PPM = 0;
// Enough to drop the float noise of an addition without touching a sensor's own resolution.
const CORRECTED_DECIMALS = 4;

// A null stays null: an offset must never turn an unknown reading into a number.
export function applyOffsets(
  raw: MeasuredValues,
  offsets: MetricOffsets,
): MeasuredValues {
  return {
    temperature: offsetValue(raw.temperature, offsets.temperature),
    humidity: offsetUnlessUnknown(raw.humidity, offsets.humidity, (value) =>
      clamp(value, LOWEST_HUMIDITY_PCT, HIGHEST_HUMIDITY_PCT),
    ),
    co2: offsetUnlessUnknown(raw.co2, offsets.co2, (value) =>
      Math.round(Math.max(LOWEST_CO2_PPM, value)),
    ),
  };
}

function offsetUnlessUnknown(
  raw: number | null,
  offset: number | undefined,
  keepPhysical: (value: number) => number,
): number | null {
  if (raw === null) return null;
  if (offset === undefined) return raw;
  return keepPhysical(offsetValue(raw, offset));
}

function offsetValue(raw: number, offset: number | undefined): number {
  if (offset === undefined) return raw;
  return roundTo(raw + offset, CORRECTED_DECIMALS);
}

function clamp(value: number, lowest: number, highest: number): number {
  return Math.min(highest, Math.max(lowest, value));
}

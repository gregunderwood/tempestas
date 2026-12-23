import {
  CALIBRATION_OFFSET_DECIMALS,
  CalibrationMethod,
  GAUGE_METRICS,
  type MetricKey,
} from '@tempestas/domain';

const METHOD_WORDS: Record<CalibrationMethod, string> = {
  [CalibrationMethod.SameMedium]: 'same medium',
  [CalibrationMethod.ByHand]: 'by hand',
};

const MINUS_SIGN = '−';
const UNKNOWN_VALUE = '—';

/** What the rules act on, said plainly wherever an offset is confirmed. */
export const RULES_ACT_ON_CORRECTED_READINGS =
  'This changes the readings the heater and CO₂ rules act on, from the next reading on.';

export function describeMethod(method: CalibrationMethod): string {
  return METHOD_WORDS[method];
}

export function formatOffset(metric: MetricKey, offset: number): string {
  const decimals = CALIBRATION_OFFSET_DECIMALS[metric];
  const magnitude = Math.abs(offset).toFixed(decimals);
  const sign = offset > 0 ? '+' : offset < 0 ? MINUS_SIGN : '±';
  return `${sign}${magnitude} ${GAUGE_METRICS[metric].unit}`;
}

// To an offset's precision, so a correction of a few hundredths shows in the value it corrects.
export function formatMetricValue(
  metric: MetricKey,
  value: number | null,
): string {
  if (value === null) return UNKNOWN_VALUE;
  const decimals = CALIBRATION_OFFSET_DECIMALS[metric];
  return `${value.toFixed(decimals)} ${GAUGE_METRICS[metric].unit}`;
}

export function labelMetric(metric: MetricKey): string {
  return GAUGE_METRICS[metric].label;
}

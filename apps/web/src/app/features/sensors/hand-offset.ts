import { CALIBRATION_OFFSET_LIMITS, type MetricKey } from '@tempestas/domain';

export type HandOffsetCheck =
  { isAccepted: true; offset: number } | { isAccepted: false; reason: string };

// The server refuses the same, so this only saves a round trip.
export function checkHandOffset(
  metric: MetricKey,
  typed: string,
): HandOffsetCheck {
  const trimmed = typed.trim();
  const offset = Number(trimmed);
  if (trimmed === '' || !Number.isFinite(offset)) {
    return { isAccepted: false, reason: 'Type an offset, such as -0.25.' };
  }
  const limit = CALIBRATION_OFFSET_LIMITS[metric];
  if (Math.abs(offset) > limit) {
    return {
      isAccepted: false,
      reason: `Beyond the ±${limit} limit: an error that large points to a faulty sensor.`,
    };
  }
  return { isAccepted: true, offset };
}

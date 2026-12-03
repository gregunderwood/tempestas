import type { QuietSensor } from '@tempestas/domain';

const CHECK_WIRING = 'check its wiring';

// Keyed by the reason's first word: a range or rate refusal carries its numbers after it.
const WORDS_BY_REFUSAL = new Map<string, string>([
  ['PROBE_MISSING', `not found on the 1-wire bus: ${CHECK_WIRING}`],
  ['READ_FAILED', `could not be read over the 1-wire bus: ${CHECK_WIRING}`],
  ['SHORT_READ', `sent only part of a reading: ${CHECK_WIRING}`],
  [
    'NO_TEMPERATURE',
    `sent a reading with no temperature in it: ${CHECK_WIRING}`,
  ],
  [
    'CRC_FAILED',
    'sent a garbled reading: check the cable and its pull-up resistor',
  ],
  ['ALL_ZERO_SCRATCHPAD', 'sent all zeros: its data line may be shorted'],
  ['POWER_ON_RESET', 'reset itself mid-reading (85 °C): check its power'],
  ['BELOW_RANGE', 'read colder than the space could plausibly be'],
  ['ABOVE_RANGE', 'read hotter than the space could plausibly be'],
  ['RATE_IMPLAUSIBLE', 'jumped faster than the air or a pipe can change'],
]);

const REFUSAL_CODE_END = /[\s(]/;

export function describeRefusal(reason: string): string {
  const code = reason.split(REFUSAL_CODE_END, 1)[0];
  return WORDS_BY_REFUSAL.get(code) ?? `refused its reading: ${reason}`;
}

export function describeQuietReason(sensor: QuietSensor): string | null {
  return sensor.reason === undefined ? null : describeRefusal(sensor.reason);
}

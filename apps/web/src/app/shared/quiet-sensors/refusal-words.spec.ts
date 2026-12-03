import { describeRefusal } from './refusal-words';

describe('describeRefusal', () => {
  it.each([
    ['PROBE_MISSING', 'not found on the 1-wire bus: check its wiring'],
    [
      'READ_FAILED ([Errno 5] Input/output error)',
      'could not be read over the 1-wire bus: check its wiring',
    ],
    [
      'CRC_FAILED',
      'sent a garbled reading: check the cable and its pull-up resistor',
    ],
    [
      'POWER_ON_RESET (85.000)',
      'reset itself mid-reading (85 °C): check its power',
    ],
    [
      'BELOW_RANGE (-45.0 < -40.0)',
      'read colder than the space could plausibly be',
    ],
    [
      'ABOVE_RANGE (61.0 > 60.0)',
      'read hotter than the space could plausibly be',
    ],
    [
      'RATE_IMPLAUSIBLE (162 C/min > 10), awaiting corroboration',
      'jumped faster than the air or a pipe can change',
    ],
    ['ALL_ZERO_SCRATCHPAD', 'sent all zeros: its data line may be shorted'],
    ['SHORT_READ', 'sent only part of a reading: check its wiring'],
    [
      'NO_TEMPERATURE',
      'sent a reading with no temperature in it: check its wiring',
    ],
  ])('puts %s into words', (reason, words) => {
    expect(describeRefusal(reason)).toBe(words);
  });

  it('passes an unknown reason on as the node gave it, rather than hiding it', () => {
    expect(describeRefusal('SENSOR_ON_FIRE')).toBe(
      'refused its reading: SENSOR_ON_FIRE',
    );
  });

  it('never mistakes a property every object has for a known reason', () => {
    expect(describeRefusal('constructor')).toBe(
      'refused its reading: constructor',
    );
  });
});

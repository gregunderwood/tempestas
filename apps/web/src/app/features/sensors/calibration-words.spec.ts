import { CalibrationMethod } from '@tempestas/domain';
import {
  describeMethod,
  formatMetricValue,
  formatOffset,
} from './calibration-words';
import { checkHandOffset } from './hand-offset';

describe('calibration words', () => {
  it('signs an offset, to its metric precision', () => {
    expect(formatOffset('temperature', -0.3)).toBe('−0.30 °C');
    expect(formatOffset('humidity', 2)).toBe('+2.0 %');
    expect(formatOffset('co2', 40)).toBe('+40 PPM');
    expect(formatOffset('temperature', 0)).toBe('±0.00 °C');
  });

  it('shows a value to the precision an offset corrects it at', () => {
    expect(formatMetricValue('temperature', 13.083)).toBe('13.08 °C');
    expect(formatMetricValue('co2', null)).toBe('—');
  });

  it('names how an offset was set', () => {
    expect(describeMethod(CalibrationMethod.SameMedium)).toBe('same medium');
    expect(describeMethod(CalibrationMethod.ByHand)).toBe('by hand');
  });
});

describe('checkHandOffset', () => {
  it('takes an offset within its limit', () => {
    expect(checkHandOffset('temperature', ' -0.25 ')).toEqual({
      isAccepted: true,
      offset: -0.25,
    });
    expect(checkHandOffset('temperature', '5')).toEqual({
      isAccepted: true,
      offset: 5,
    });
  });

  it('refuses an offset beyond its limit, as the server would', () => {
    expect(checkHandOffset('temperature', '5.01')).toEqual({
      isAccepted: false,
      reason: expect.stringContaining('±5 limit'),
    });
  });

  it.each(['', 'warm', 'Infinity'])('refuses "%s"', (typed) => {
    expect(checkHandOffset('co2', typed).isAccepted).toBe(false);
  });
});

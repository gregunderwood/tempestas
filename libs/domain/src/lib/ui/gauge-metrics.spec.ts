import { GAUGE_METRICS, pickGaugeColor } from './gauge-metrics';

describe('pickGaugeColor', () => {
  it('picks the last threshold at or below the value', () => {
    expect(pickGaugeColor(GAUGE_METRICS.co2, 250)).toBe('blue');
    expect(pickGaugeColor(GAUGE_METRICS.co2, 300)).toBe('green');
    expect(pickGaugeColor(GAUGE_METRICS.co2, 1749)).toBe('green');
    expect(pickGaugeColor(GAUGE_METRICS.co2, 1750)).toBe('orange');
    expect(pickGaugeColor(GAUGE_METRICS.co2, 2200)).toBe('red');
  });

  it('handles the non-monotonic humidity bands', () => {
    expect(pickGaugeColor(GAUGE_METRICS.humidity, 5)).toBe('red');
    expect(pickGaugeColor(GAUGE_METRICS.humidity, 30)).toBe('green');
    expect(pickGaugeColor(GAUGE_METRICS.humidity, 70)).toBe('orange');
    expect(pickGaugeColor(GAUGE_METRICS.humidity, 90)).toBe('red');
  });

  it('returns null for a null value, which a nullable co2 reading needs', () => {
    expect(pickGaugeColor(GAUGE_METRICS.co2, null)).toBeNull();
  });

  it('covers sub-zero temperature', () => {
    expect(pickGaugeColor(GAUGE_METRICS.temperature, -10)).toBe('blue');
    expect(pickGaugeColor(GAUGE_METRICS.temperature, 2)).toBe('purple');
  });
});

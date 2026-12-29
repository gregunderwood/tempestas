import { applyOffsets, NO_OFFSETS } from './apply-calibration';

const RAW = { temperature: 12.75, humidity: 55.2, co2: 812 };

describe('applyOffsets', () => {
  it('adds each metric its own offset', () => {
    expect(
      applyOffsets(RAW, { temperature: 0.33, humidity: -2.5, co2: 40 }),
    ).toEqual({ temperature: 13.08, humidity: 52.7, co2: 852 });
  });

  it('passes every metric with no offset through unchanged', () => {
    expect(applyOffsets(RAW, NO_OFFSETS)).toEqual(RAW);
    expect(applyOffsets(RAW, { humidity: 1 })).toEqual({
      ...RAW,
      humidity: 56.2,
    });
  });

  // An offset must never turn an unknown reading into a number the rules would act on.
  it('keeps an unknown humidity and CO2 null', () => {
    expect(
      applyOffsets(
        { temperature: 20, humidity: null, co2: null },
        { humidity: 5, co2: 100 },
      ),
    ).toEqual({ temperature: 20, humidity: null, co2: null });
  });

  it('drops the float noise of the addition', () => {
    expect(
      applyOffsets({ ...RAW, temperature: 0.1 }, { temperature: 0.2 }),
    ).toEqual(expect.objectContaining({ temperature: 0.3 }));
  });

  it('keeps humidity between 0 and 100 %', () => {
    expect(
      applyOffsets({ ...RAW, humidity: 98 }, { humidity: 5 }).humidity,
    ).toBe(100);
    expect(
      applyOffsets({ ...RAW, humidity: 3 }, { humidity: -5 }).humidity,
    ).toBe(0);
  });

  it('keeps CO2 a whole number of ppm, and never below zero', () => {
    expect(applyOffsets(RAW, { co2: 12.4 }).co2).toBe(824);
    expect(applyOffsets({ ...RAW, co2: 150 }, { co2: -200 }).co2).toBe(0);
  });
});

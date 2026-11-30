import {
  intersectStretches,
  measureStretches,
  mergeStretches,
} from './stretches';

const STRETCHES_A_SIDE = 5000;
const LINEAR_BUDGET_MS = 3000;

describe('mergeStretches', () => {
  it('joins overlapping and touching stretches, oldest first', () => {
    expect(
      mergeStretches([
        { fromMs: 50, toMs: 60 },
        { fromMs: 0, toMs: 10 },
        { fromMs: 10, toMs: 20 },
        { fromMs: 15, toMs: 30 },
      ]),
    ).toEqual([
      { fromMs: 0, toMs: 30 },
      { fromMs: 50, toMs: 60 },
    ]);
  });

  it('drops empty stretches', () => {
    expect(mergeStretches([{ fromMs: 5, toMs: 5 }])).toEqual([]);
  });
});

describe('intersectStretches', () => {
  it('keeps only the time in both', () => {
    expect(
      intersectStretches(
        [
          { fromMs: 0, toMs: 10 },
          { fromMs: 20, toMs: 40 },
        ],
        [{ fromMs: 5, toMs: 25 }],
      ),
    ).toEqual([
      { fromMs: 5, toMs: 10 },
      { fromMs: 20, toMs: 25 },
    ]);
  });

  it('merges each side before it sweeps', () => {
    expect(
      intersectStretches(
        [
          { fromMs: 30, toMs: 50 },
          { fromMs: 0, toMs: 20 },
          { fromMs: 10, toMs: 25 },
        ],
        [
          { fromMs: 40, toMs: 60 },
          { fromMs: 15, toMs: 35 },
        ],
      ),
    ).toEqual([
      { fromMs: 15, toMs: 25 },
      { fromMs: 30, toMs: 35 },
      { fromMs: 40, toMs: 50 },
    ]);
  });

  it('sweeps thousands of stretches a side in one pass', () => {
    const everyOtherTen = (offsetMs: number) =>
      Array.from({ length: STRETCHES_A_SIDE }, (_, index) => ({
        fromMs: index * 20 + offsetMs,
        toMs: index * 20 + offsetMs + 10,
      }));
    const startedMs = performance.now();
    const overlaps = intersectStretches(everyOtherTen(0), everyOtherTen(5));
    const elapsedMs = performance.now() - startedMs;
    expect(overlaps).toHaveLength(STRETCHES_A_SIDE);
    expect(measureStretches(overlaps)).toBe(STRETCHES_A_SIDE * 5);
    expect(elapsedMs).toBeLessThan(LINEAR_BUDGET_MS);
  });

  it('is empty when nothing overlaps', () => {
    expect(
      intersectStretches([{ fromMs: 0, toMs: 10 }], [{ fromMs: 10, toMs: 20 }]),
    ).toEqual([]);
  });
});

describe('measureStretches', () => {
  it('counts overlapping time once', () => {
    expect(
      measureStretches([
        { fromMs: 0, toMs: 10 },
        { fromMs: 5, toMs: 15 },
      ]),
    ).toBe(15);
  });
});

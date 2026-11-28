import {
  intersectStretches,
  measureStretches,
  mergeStretches,
} from './stretches';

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

import type { WaitingBox } from '@tempestas/domain';
import { chooseNewerWaitingBoxes } from './live-waiting-boxes';

const BENCH_BOX = { id: 'bench-box-id', name: 'bench-box' } as WaitingBox;

describe('chooseNewerWaitingBoxes', () => {
  const fetched = { payload: [BENCH_BOX], requestedAt: 1_000 };

  it('takes a push received after the request was sent', () => {
    expect(
      chooseNewerWaitingBoxes(fetched, { boxes: [], receivedAt: 1_000 }),
    ).toEqual([]);
  });

  it('keeps the fetch over an older push, and takes any push before a fetch', () => {
    expect(
      chooseNewerWaitingBoxes(fetched, { boxes: [], receivedAt: 999 }),
    ).toEqual([BENCH_BOX]);
    expect(
      chooseNewerWaitingBoxes(null, { boxes: [BENCH_BOX], receivedAt: 1 }),
    ).toEqual([BENCH_BOX]);
    expect(chooseNewerWaitingBoxes(null, null)).toEqual([]);
  });
});

import type { WaitingMachine } from '@tempestas/domain';
import { chooseNewerWaitingMachines } from './live-waiting-machines';

const BENCH_MACHINE = {
  id: 'bench-machine-id',
  name: 'bench-machine',
} as WaitingMachine;

describe('chooseNewerWaitingMachines', () => {
  const fetched = { payload: [BENCH_MACHINE], requestedAt: 1_000 };

  it('takes a push received after the request was sent', () => {
    expect(
      chooseNewerWaitingMachines(fetched, { machines: [], receivedAt: 1_000 }),
    ).toEqual([]);
  });

  it('keeps the fetch over an older push, and takes any push before a fetch', () => {
    expect(
      chooseNewerWaitingMachines(fetched, { machines: [], receivedAt: 999 }),
    ).toEqual([BENCH_MACHINE]);
    expect(
      chooseNewerWaitingMachines(null, {
        machines: [BENCH_MACHINE],
        receivedAt: 1,
      }),
    ).toEqual([BENCH_MACHINE]);
    expect(chooseNewerWaitingMachines(null, null)).toEqual([]);
  });
});

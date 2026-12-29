import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { GOODBYE_DEADLINE_MS } from '../hardware/mqtt-hardware.service';
import { exitWhenStopOverruns, STOP_DEADLINE_MS } from './stop-deadline';

class FakeProcess extends EventEmitter {
  readonly exit = vi.fn<NodeJS.Process['exit']>();
}

describe('exitWhenStopOverruns', () => {
  let fakeProcess: FakeProcess;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    fakeProcess = new FakeProcess();
    exitWhenStopOverruns(fakeProcess as unknown as NodeJS.Process);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['SIGTERM', 'SIGINT'])(
    'exits once a stop asked for by %s has run past its deadline',
    (signal) => {
      fakeProcess.emit(signal);

      vi.advanceTimersByTime(STOP_DEADLINE_MS - 1);
      expect(fakeProcess.exit).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(fakeProcess.exit).toHaveBeenCalledWith(0);
    },
  );

  it('never exits a server nobody asked to stop', () => {
    vi.advanceTimersByTime(STOP_DEADLINE_MS * 10);

    expect(fakeProcess.exit).not.toHaveBeenCalled();
  });

  it('stops listening after the first signal, so the one Nest raises to finish still ends the process', () => {
    fakeProcess.emit('SIGTERM');

    expect(fakeProcess.listenerCount('SIGTERM')).toBe(0);
  });

  it('leaves the goodbye to the broker time to finish', () => {
    expect(STOP_DEADLINE_MS).toBeGreaterThan(GOODBYE_DEADLINE_MS);
  });
});

import { Logger } from '@nestjs/common';

/** Well inside systemd's 90 s, and longer than the goodbye to the broker, which must never be cut short. */
export const STOP_DEADLINE_MS = 6_000;
const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;
const EXIT_SUCCESS = 0;

type StoppableProcess = Pick<NodeJS.Process, 'once' | 'exit'>;

// A web request waiting on a silent database never ends, and Nest waits for every request before it exits.
export function exitWhenStopOverruns(
  stoppable: StoppableProcess = process,
): void {
  for (const signal of STOP_SIGNALS) {
    // `once`, because Nest ends its stop by raising the signal again with nobody listening.
    stoppable.once(signal, () => startStopDeadline(stoppable));
  }
}

function startStopDeadline(stoppable: StoppableProcess): void {
  setTimeout(() => {
    Logger.warn(
      `Still stopping ${STOP_DEADLINE_MS}ms after being asked to, so exiting without waiting for what is left`,
      'StopDeadline',
    );
    stoppable.exit(EXIT_SUCCESS);
  }, STOP_DEADLINE_MS).unref();
}

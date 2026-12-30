import {
  PUMPHOUSE_BOARD_LOADS,
  buildSetTheDeadManScenes,
} from '../support/set-the-dead-man';
import {
  EMPTY_STARTING_STATE,
  SIMULATED_PI,
  readStartingState,
  sendStartingStateBack,
  type StartingState,
} from '../support/simulated-pi';
import { walkthrough } from '../support/walkthrough';
import { removeDevicesNamedFrom } from '../stack/test-devices';
import type { StackApi } from '../support/stack';

const RESTORED_DEVICE_PREFIX = 'Walkthrough';

let startingState: StartingState = EMPTY_STARTING_STATE;

async function removeLoads(stackApi: StackApi): Promise<void> {
  for (const load of PUMPHOUSE_BOARD_LOADS) {
    await removeDevicesNamedFrom(stackApi, load.name);
  }
}

// The stack's simulated Pi plays the pumphouse board.
walkthrough({
  name: 'set-the-dead-man-on-the-stack',
  title: 'Setting how long an agent holds its relays',
  startAt: '/devices',
  prepare: async ({ stackApi }) => {
    await removeLoads(stackApi);
    startingState = await readStartingState(stackApi);
  },
  cleanUp: async ({ stackApi, browser, baseURL }) => {
    await removeLoads(stackApi);
    await sendStartingStateBack(
      stackApi,
      browser,
      baseURL,
      startingState,
      RESTORED_DEVICE_PREFIX,
    );
  },
  scenes: buildSetTheDeadManScenes(SIMULATED_PI),
});

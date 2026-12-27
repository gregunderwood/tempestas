import {
  buildClaimTheRelayLinesScenes,
  listGreenhouseBoardLoads,
} from '../support/claim-the-relay-lines';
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

// The stack's simulated Pi plays the greenhouse board, with the lights off and the fans on while cut off.
const LOADS = listGreenhouseBoardLoads({
  hpsLights: 'Off',
  mhLight: 'Off',
  exhaustFans: 'On',
});
const RESTORED_DEVICE_PREFIX = 'Walkthrough';

let startingState: StartingState = EMPTY_STARTING_STATE;

async function removeLoads(stackApi: StackApi): Promise<void> {
  for (const load of LOADS) {
    await removeDevicesNamedFrom(stackApi, load.name);
  }
}

walkthrough({
  name: 'claim-the-relay-lines-on-the-stack',
  title: 'Claiming the relay lines, each with its cut-off level',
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
  scenes: buildClaimTheRelayLinesScenes(SIMULATED_PI, LOADS),
});

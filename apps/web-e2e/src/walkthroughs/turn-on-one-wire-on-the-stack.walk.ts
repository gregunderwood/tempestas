import {
  EMPTY_STARTING_STATE,
  SIMULATED_PI,
  addLoads,
  readStartingState,
  rebootSimulatedPi,
  sendStartingStateBack,
  type StartingState,
} from '../support/simulated-pi';
import { buildTurnOnOneWireScenes } from '../support/turn-on-one-wire';
import { walkthrough } from '../support/walkthrough';
import { removeDevicesNamedFrom } from '../stack/test-devices';

const RESTORED_DEVICE_PREFIX = 'Walkthrough';
const LOAD_NAMES = ['Heat tape', 'Heater', 'Exhaust fan'];
const ONE_WIRE_PIN = 17;

let startingState: StartingState = EMPTY_STARTING_STATE;

walkthrough({
  name: 'turn-on-one-wire-on-the-stack',
  title: 'Turning on 1-wire and naming the probes, from the web',
  startAt: `/nodes/${SIMULATED_PI}`,
  prepare: async ({ stackApi }) => {
    startingState = await readStartingState(stackApi);
    await addLoads(
      stackApi,
      startingState.pins.map((pin, index) => ({
        pin,
        name: LOAD_NAMES[index],
      })),
    );
  },
  cleanUp: async ({ stackApi, browser, baseURL }) => {
    for (const name of LOAD_NAMES) {
      await removeDevicesNamedFrom(stackApi, name);
    }
    await sendStartingStateBack(
      stackApi,
      browser,
      baseURL,
      startingState,
      RESTORED_DEVICE_PREFIX,
    );
    await rebootSimulatedPi(stackApi, browser, baseURL);
  },
  scenes: buildTurnOnOneWireScenes({
    name: SIMULATED_PI,
    oneWirePin: ONE_WIRE_PIN,
    probeNames: ['pipe', 'tank', 'air'],
  }),
});

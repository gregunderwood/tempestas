import {
  buildReplaceAMachineScenes,
  cancelWaitingMachines,
} from '../support/add-hardware';
import { SIMULATED_PI } from '../support/simulated-pi';
import { walkthrough } from '../support/walkthrough';

walkthrough({
  name: 'replace-an-agent-on-the-stack',
  title: 'Giving a reflashed Pi its old place back, and changing your mind',
  startAt: '/nodes',
  prepare: ({ stackApi }) => cancelWaitingMachines(stackApi),
  cleanUp: ({ stackApi }) => cancelWaitingMachines(stackApi),
  scenes: buildReplaceAMachineScenes(SIMULATED_PI),
});

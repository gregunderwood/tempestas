import {
  buildAddHardwareScenes,
  buildCancelTheMachineScene,
  cancelWaitingMachines,
} from '../support/add-hardware';
import { walkthrough } from '../support/walkthrough';

const MACHINE_NAME = 'bench-pi';

walkthrough({
  name: 'add-an-agent-on-the-stack',
  title: 'Adding an agent, and cancelling it before it joins',
  startAt: '/nodes',
  prepare: ({ stackApi }) => cancelWaitingMachines(stackApi),
  cleanUp: ({ stackApi }) => cancelWaitingMachines(stackApi),
  scenes: [
    ...buildAddHardwareScenes(MACHINE_NAME),
    buildCancelTheMachineScene(MACHINE_NAME),
  ],
});

import { test } from '@playwright/test';
import { buildAddHardwareScenes } from '../support/add-hardware';
import { demo } from '../support/demo';

const JOINING_MACHINE_VARIABLE = 'TEMPESTAS_DEMO_JOINING_MACHINE';
const joiningMachineName = process.env[JOINING_MACHINE_VARIABLE] ?? '';

// Checked when the demo runs, not when it is listed, so listing the demos needs no machine.
test.beforeEach(() => {
  if (joiningMachineName === '') {
    throw new Error(
      `set ${JOINING_MACHINE_VARIABLE} to the name the new agent will have, and publish the clip only once the code it shows is used or expired`,
    );
  }
});

demo({
  name: 'add-an-agent',
  title: 'Adding an agent to the leader',
  startAt: '/nodes',
  scenes: buildAddHardwareScenes(joiningMachineName),
});

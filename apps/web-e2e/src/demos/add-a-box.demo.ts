import { test } from '@playwright/test';
import { buildAddABoxScenes } from '../support/add-a-box';
import { demo } from '../support/demo';

const JOINING_BOX_VARIABLE = 'TEMPESTAS_DEMO_JOINING_BOX';
const joiningBoxName = process.env[JOINING_BOX_VARIABLE] ?? '';

// Checked when the demo runs, not when it is listed, so listing the demos needs no box.
test.beforeEach(() => {
  if (joiningBoxName === '') {
    throw new Error(
      `set ${JOINING_BOX_VARIABLE} to the name the new box will have, and publish the clip only once the code it shows is used or expired`,
    );
  }
});

demo({
  name: 'add-a-box',
  title: 'Adding a second box to the leader',
  startAt: '/nodes',
  scenes: buildAddABoxScenes(joiningBoxName),
});

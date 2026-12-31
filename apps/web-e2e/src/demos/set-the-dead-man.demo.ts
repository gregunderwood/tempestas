import { test } from '@playwright/test';
import { demo } from '../support/demo';
import { buildSetTheDeadManScenes } from '../support/set-the-dead-man';

// The pumphouse machine joins another machine's server, so the address the demo opens does not name it.
const NODE_VARIABLE = 'TEMPESTAS_DEMO_NODE';
const NODE_NAME = process.env[NODE_VARIABLE] ?? '';

// Checked when the demo runs, not when it is listed, so listing the demos needs no node.
test.beforeEach(() => {
  if (NODE_NAME === '') {
    throw new Error(
      `set ${NODE_VARIABLE} to the slug of the agent that drives the heater and heat tape`,
    );
  }
});

demo({
  name: 'set-the-dead-man',
  title: 'Setting how long an agent holds its relays',
  startAt: '/devices',
  scenes: buildSetTheDeadManScenes(NODE_NAME),
});

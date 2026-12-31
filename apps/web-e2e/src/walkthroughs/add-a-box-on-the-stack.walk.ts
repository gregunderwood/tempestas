import {
  buildAddABoxScenes,
  buildCancelTheBoxScene,
  cancelWaitingBoxes,
} from '../support/add-a-box';
import { walkthrough } from '../support/walkthrough';

const BOX_NAME = 'bench-pi';

walkthrough({
  name: 'add-a-box-on-the-stack',
  title: 'Adding an agent, and cancelling it before it joins',
  startAt: '/nodes',
  prepare: ({ stackApi }) => cancelWaitingBoxes(stackApi),
  cleanUp: ({ stackApi }) => cancelWaitingBoxes(stackApi),
  scenes: [...buildAddABoxScenes(BOX_NAME), buildCancelTheBoxScene(BOX_NAME)],
});

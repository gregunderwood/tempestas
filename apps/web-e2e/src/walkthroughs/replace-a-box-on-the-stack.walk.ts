import {
  buildReplaceABoxScenes,
  cancelWaitingBoxes,
} from '../support/add-a-box';
import { SIMULATED_PI } from '../support/simulated-pi';
import { walkthrough } from '../support/walkthrough';

walkthrough({
  name: 'replace-a-box-on-the-stack',
  title: 'Giving a reflashed box its old node back, and changing your mind',
  startAt: '/nodes',
  prepare: ({ stackApi }) => cancelWaitingBoxes(stackApi),
  cleanUp: ({ stackApi }) => cancelWaitingBoxes(stackApi),
  scenes: buildReplaceABoxScenes(SIMULATED_PI),
});

import type { WaitingBox } from '@tempestas/domain';
import {
  buildAddABoxScenes,
  buildCancelTheBoxScene,
} from '../support/add-a-box';
import type { StackApi } from '../support/stack';
import { walkthrough } from '../support/walkthrough';

const BOX_NAME = 'bench-box';

async function cancelWaitingBoxes(stackApi: StackApi): Promise<void> {
  for (const box of await stackApi.get<WaitingBox[]>('/api/boxes')) {
    await stackApi.delete(`/api/boxes/${box.id}`);
  }
}

walkthrough({
  name: 'add-a-box-on-the-stack',
  title: 'Adding a box, and cancelling it before it joins',
  startAt: '/nodes',
  prepare: ({ stackApi }) => cancelWaitingBoxes(stackApi),
  cleanUp: ({ stackApi }) => cancelWaitingBoxes(stackApi),
  scenes: [...buildAddABoxScenes(BOX_NAME), buildCancelTheBoxScene(BOX_NAME)],
});

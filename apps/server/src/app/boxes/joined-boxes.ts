import { Injectable } from '@nestjs/common';
import { WaitingBoxStore } from './waiting-box-store';
import { WaitingBoxes } from './waiting-boxes';

/** What the node registry asks at each hello: is this a box whose login this leader made? */
@Injectable()
export class JoinedBoxes {
  constructor(
    private readonly store: WaitingBoxStore,
    private readonly waitingBoxes: WaitingBoxes,
  ) {}

  isJoining(nodeName: string, helloAt: Date): Promise<boolean> {
    return this.store.hasLoginMadeBefore(nodeName, helloAt);
  }

  async finishJoining(nodeName: string): Promise<void> {
    await this.store.deleteByName(nodeName);
    await this.waitingBoxes.publish();
  }
}

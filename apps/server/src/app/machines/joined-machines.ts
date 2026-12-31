import { Injectable } from '@nestjs/common';
import { WaitingMachineStore } from './waiting-machine-store';
import { WaitingMachines } from './waiting-machines';

/** What the node registry asks at each hello: is this a machine whose login this leader made? */
@Injectable()
export class JoinedMachines {
  constructor(
    private readonly store: WaitingMachineStore,
    private readonly waitingMachines: WaitingMachines,
  ) {}

  isJoining(nodeName: string, helloAt: Date): Promise<boolean> {
    return this.store.hasLoginMadeBefore(nodeName, helloAt);
  }

  async finishJoining(nodeName: string): Promise<void> {
    await this.store.deleteByName(nodeName);
    await this.waitingMachines.publish();
  }
}

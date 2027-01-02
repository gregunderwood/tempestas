import { Injectable } from '@nestjs/common';
import { readShortHostName } from '@tempestas/machine-upgrade';
import type { NodeId } from '@tempestas/domain';
import { FollowedLeader } from './followed-leader';

/** The controllers this server knows by name: itself and, on a follower, its leader. */
@Injectable()
export class ControllerNames {
  private readonly names: ReadonlySet<string | null>;

  constructor(followedLeader: FollowedLeader) {
    this.names = new Set([readShortHostName(), followedLeader.name]);
  }

  has(nodeId: NodeId): boolean {
    return this.names.has(nodeId);
  }
}

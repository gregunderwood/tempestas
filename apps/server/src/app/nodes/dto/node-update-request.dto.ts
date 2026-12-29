import { IsString, Matches } from 'class-validator';
import { AGENT_VERSION, type NodeUpdateRequest } from '@tempestas/domain';

// Not only releases: a node that updates through apt can be offered a bench build from the mirror.
export class NodeUpdateRequestDto implements NodeUpdateRequest {
  @IsString()
  @Matches(AGENT_VERSION, {
    message:
      'version must be an agent version, such as 1.6.3 or 1.6.3-dev+abc1234',
  })
  version!: string;
}

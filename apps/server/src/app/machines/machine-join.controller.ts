import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { JoinedMachine } from '@tempestas/domain';
import { JoinMachineDto } from './dto/join-machine.dto';
import { MachineJoinService } from './machine-join.service';

// Far more than anyone pastes, and far too few to search for a code.
const JOIN_ATTEMPT_LIMIT = { default: { ttl: 60_000, limit: 10 } };

// An agent released before the machines address still joins here, and one handler keeps one guess limit for both.
const JOIN_PATH_OF_EARLIER_AGENTS = 'boxes';

@Controller(['machines', JOIN_PATH_OF_EARLIER_AGENTS])
export class MachineJoinController {
  // Named, so the HTTP test can build it: vitest emits no decorator metadata.
  constructor(
    @Inject(MachineJoinService)
    private readonly machineJoins: MachineJoinService,
  ) {}

  @Post('join')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Throttle(JOIN_ATTEMPT_LIMIT)
  join(@Body() request: JoinMachineDto): Promise<JoinedMachine> {
    return this.machineJoins.join(request.code);
  }
}

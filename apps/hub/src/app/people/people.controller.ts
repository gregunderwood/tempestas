import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import type { HubPerson } from '@tempestas/domain';
import { OwnerGuard } from '../auth/owner.guard';
import { CurrentSignIn } from '../auth/signed-in.decorator';
import { SignedInGuard } from '../auth/signed-in.guard';
import type { SignedIn } from '../auth/signed-in-request';
import { InvitePersonDto } from './dto/invite-person.dto';
import { PeopleService } from './people.service';

@Controller('people')
@UseGuards(SignedInGuard, OwnerGuard)
export class PeopleController {
  constructor(private readonly people: PeopleService) {}

  @Get()
  list(): Promise<HubPerson[]> {
    return this.people.list();
  }

  @Post('invitations')
  invite(
    @Body() invitation: InvitePersonDto,
    @CurrentSignIn() signedIn: SignedIn,
  ): Promise<HubPerson> {
    return this.people.invite(invitation.email, signedIn.person);
  }
}

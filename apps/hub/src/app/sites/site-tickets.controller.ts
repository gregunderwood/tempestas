import { Controller, Param, Post, UseGuards } from '@nestjs/common';
import type { HubSiteTicket } from '@tempestas/domain';
import { CurrentSignIn } from '../auth/signed-in.decorator';
import { SignedInGuard } from '../auth/signed-in.guard';
import type { SignedIn } from '../auth/signed-in-request';
import { SiteHandOffService } from './site-hand-off.service';

@Controller('sites')
@UseGuards(SignedInGuard)
export class SiteTicketsController {
  constructor(private readonly handOff: SiteHandOffService) {}

  @Post(':slug/ticket')
  async issue(
    @Param('slug') slug: string,
    @CurrentSignIn() signedIn: SignedIn,
  ): Promise<HubSiteTicket> {
    return { ticket: await this.handOff.issueTicket(signedIn.person, slug) };
  }
}

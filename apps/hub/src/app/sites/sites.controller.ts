import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { HubSite, HubSiteAccess, HubSiteGrant } from '@tempestas/domain';
import { OwnerGuard } from '../auth/owner.guard';
import { CurrentSignIn } from '../auth/signed-in.decorator';
import { SignedInGuard } from '../auth/signed-in.guard';
import type { SignedIn } from '../auth/signed-in-request';
import { GrantSiteAccessDto } from './dto/grant-site-access.dto';
import { GrantsService } from './grants.service';
import { SitesService } from './sites.service';

@Controller('sites')
@UseGuards(SignedInGuard)
export class SitesController {
  constructor(
    private readonly sites: SitesService,
    private readonly grants: GrantsService,
  ) {}

  @Get()
  list(@CurrentSignIn() signedIn: SignedIn): Promise<HubSite[]> {
    return this.sites.listVisibleTo(signedIn.person);
  }

  @Get('access')
  @UseGuards(OwnerGuard)
  listAccess(): Promise<HubSiteAccess[]> {
    return this.grants.listAccess();
  }

  @Post(':slug/grants')
  @UseGuards(OwnerGuard)
  grant(
    @Param('slug') slug: string,
    @Body() grant: GrantSiteAccessDto,
    @CurrentSignIn() signedIn: SignedIn,
  ): Promise<HubSiteGrant> {
    return this.grants.grant(slug, grant.email, grant.role, signedIn.person);
  }

  @Delete(':slug/grants/:personId')
  @UseGuards(OwnerGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  revoke(
    @Param('slug') slug: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @CurrentSignIn() signedIn: SignedIn,
  ): Promise<void> {
    return this.grants.revoke(slug, personId, signedIn.person);
  }
}

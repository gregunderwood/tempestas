import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Query,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import { readSiteSlug } from '../sites/site-address';
import { SitesService } from '../sites/sites.service';

export const TLS_ALLOWED_PATH = 'internal/tls-allowed';

/**
 * Caddy's on-demand TLS asks here before getting a certificate, so only an entered site's subdomain
 * ever gets one. Nothing from outside reaches it: Caddy sends only /api/* on the hub's own address, and
 * the site handler answers every name under the sites itself.
 */
@Controller()
@SkipThrottle()
export class TlsAllowedController {
  constructor(
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly sites: SitesService,
  ) {}

  @Get(TLS_ALLOWED_PATH)
  async check(@Query('domain') domain: string | undefined): Promise<string> {
    const slug = readSiteSlug(domain, this.config.siteOrigin);
    if (!slug || !(await this.sites.findBySlug(slug))) {
      throw new NotFoundException();
    }
    return 'ok';
  }
}

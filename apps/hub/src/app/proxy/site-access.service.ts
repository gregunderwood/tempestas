import { Inject, Injectable } from '@nestjs/common';
import type { HubSiteContext } from '@tempestas/domain';
import { SessionsService } from '../auth/sessions.service';
import { Clock } from '../common/clock';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import { GrantsService } from '../sites/grants.service';
import type { SiteEntity } from '../sites/models';
import {
  type HandOffRefusal,
  SiteHandOffService,
} from '../sites/site-hand-off.service';
import { SitesService } from '../sites/sites.service';
import { buildSiteContext } from './site-context';
import { SITE_SESSION_LIFETIME_MS } from './site-cookie';
import {
  issueSiteSessionToken,
  readSiteSessionToken,
} from './site-session-tokens';

/** A person looking at one site, as one request found them: signed in to the hub, and holding a live grant there. */
export interface SiteViewer {
  sessionId: string;
  personId: string;
  site: SiteEntity;
  accessEndsAt: Date;
}

export type SiteArrivalRefusal = HandOffRefusal | 'session-ended';

export type SiteArrival =
  | { isAdmitted: true; siteSessionToken: string }
  | { isAdmitted: false; reason: SiteArrivalRefusal };

/** Who may look at a site through the hub, decided afresh on every request: nothing here is cached. */
@Injectable()
export class SiteAccessService {
  constructor(
    private readonly sites: SitesService,
    private readonly grants: GrantsService,
    private readonly sessions: SessionsService,
    private readonly handOff: SiteHandOffService,
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly clock: Clock,
  ) {}

  findSite(slug: string): Promise<SiteEntity | null> {
    return this.sites.findBySlug(slug);
  }

  /** Exchanges a hand-off ticket for the site's own session token. */
  async arrive(ticket: string, site: SiteEntity): Promise<SiteArrival> {
    const redemption = await this.handOff.redeemTicket(ticket, site);
    if (!redemption.isAdmitted) {
      return redemption;
    }
    if (!(await this.sessions.findSignedInPerson(redemption.sessionId))) {
      return { isAdmitted: false, reason: 'session-ended' };
    }
    const siteSessionToken = issueSiteSessionToken(
      {
        sessionId: redemption.sessionId,
        siteSlug: site.slug,
        expiresAt: new Date(
          this.clock.now().getTime() + SITE_SESSION_LIFETIME_MS,
        ),
      },
      this.config.sessionKey,
    );
    return { isAdmitted: true, siteSessionToken };
  }

  async findLiveViewer(
    siteSessionToken: string | undefined,
    site: SiteEntity,
  ): Promise<SiteViewer | null> {
    const claims = readSiteSessionToken(siteSessionToken, {
      key: this.config.sessionKey,
      now: this.clock.now(),
    });
    if (!claims || claims.siteSlug !== site.slug) {
      return null;
    }
    const person = await this.sessions.findSignedInPerson(claims.sessionId);
    const grant = person
      ? await this.grants.findLiveGrant(site.id, person.id)
      : null;
    if (!person || !grant) {
      return null;
    }
    return {
      sessionId: claims.sessionId,
      personId: person.id,
      site,
      accessEndsAt: claims.expiresAt,
    };
  }

  /** Names only the sites the viewer holds a live grant on, read afresh like every other check here. */
  async describeContext(viewer: SiteViewer): Promise<HubSiteContext> {
    const grantedSites = await this.grants.listGrantedSites(viewer.personId);
    return buildSiteContext(
      viewer.site,
      grantedSites,
      this.config.publicOrigin,
    );
  }

  async isStillLive(viewer: SiteViewer): Promise<boolean> {
    if (viewer.accessEndsAt <= this.clock.now()) {
      return false;
    }
    const person = await this.sessions.findSignedInPerson(viewer.sessionId);
    return (
      person?.id === viewer.personId &&
      (await this.grants.findLiveGrant(viewer.site.id, viewer.personId)) !==
        null
    );
  }
}

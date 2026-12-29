import { Inject, Injectable, Logger } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  HUB_PAGE_PATHS,
  SIGN_IN_REFUSAL_QUERY,
  SITE_CONTEXT_PATH,
  SITE_ENTRY_PATH,
  SITE_TICKET_QUERY,
  type SiteRefusal,
} from '@tempestas/domain';
import type { NextFunction, Request, Response } from 'express';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import type { SiteEntity } from '../sites/models';
import { isUnderSiteOrigin, readSiteSlug } from '../sites/site-address';
import { LeaderForwarder } from './leader-forwarder';
import { SiteAccessService, type SiteViewer } from './site-access.service';
import { SiteConnectionsService } from './site-connections.service';
import {
  readCookieFromHeader,
  SITE_COOKIE,
  SITE_COOKIE_OPTIONS,
  SITE_SESSION_LIFETIME_MS,
} from './site-cookie';
import {
  answerWithError,
  closeWithStatus,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_SERVICE_UNAVAILABLE,
  isPageNavigation,
  SITE_ACCESS_DENIED,
  SITE_NOT_SERVED,
  UNKNOWN_SITE,
  VIEWER_READ_ONLY,
} from './site-refusals';
import {
  hasRequestBody,
  isAllowedForViewer,
  type ViewerRequest,
} from './viewer-rule';

// The hub's own paths on a site's subdomain; the dashboard has nothing under them.
const HUB_PATH_PREFIX = '/.hub/';
const HUB_PATH_METHOD = 'GET';
const ADDRESS_BASE = 'http://site.invalid';

/**
 * Everything on a site's subdomain, in this order: the viewer rule, the site, the hub's own entry
 * path, a live grant, the hub's own context path, and only then the leader.
 */
@Injectable()
export class SiteRequestHandler {
  private readonly logger = new Logger(SiteRequestHandler.name);

  constructor(
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly access: SiteAccessService,
    private readonly connections: SiteConnectionsService,
    private readonly forwarder: LeaderForwarder,
  ) {}

  async handleRequest(
    request: Request,
    response: Response,
    next: NextFunction,
  ): Promise<void> {
    if (!isUnderSiteOrigin(request.headers.host, this.config.siteOrigin)) {
      next();
      return;
    }
    const slug = readSiteSlug(request.headers.host, this.config.siteOrigin);
    if (!slug) {
      answerWithError(response, HTTP_NOT_FOUND, UNKNOWN_SITE);
      return;
    }
    try {
      await this.answerOnSite(slug, request, response);
    } catch (error) {
      this.logger.error(`A request to ${slug} failed: ${String(error)}`);
      answerWithError(response, HTTP_SERVICE_UNAVAILABLE, SITE_NOT_SERVED);
    }
  }

  async handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    socket.on('error', () => socket.destroy());
    const slug = readSiteSlug(request.headers.host, this.config.siteOrigin);
    if (!slug) {
      // Not a site, and not the hub's own sites feed, which is told apart before this.
      socket.destroy();
      return;
    }
    try {
      await this.upgradeOnSite(slug, request, socket, head);
    } catch (error) {
      this.logger.error(`An upgrade at ${slug} failed: ${String(error)}`);
      closeWithStatus(socket, HTTP_SERVICE_UNAVAILABLE);
    }
  }

  private async answerOnSite(
    slug: string,
    request: Request,
    response: Response,
  ): Promise<void> {
    if (!isAllowedForViewer(viewerRequestOf(request))) {
      answerWithError(response, HTTP_FORBIDDEN, VIEWER_READ_ONLY);
      return;
    }
    const site = await this.access.findSite(slug);
    if (!site || isOtherHubPath(request)) {
      answerWithError(response, HTTP_NOT_FOUND, UNKNOWN_SITE);
      return;
    }
    if (isEntryRequest(request)) {
      await this.enter(site, request, response);
      return;
    }
    const checkedAt = this.connections.markAccessCheck();
    const viewer = await this.access.findLiveViewer(
      readCookieFromHeader(request.headers.cookie, SITE_COOKIE),
      site,
    );
    if (!viewer) {
      this.refuseAccess(request, response);
      return;
    }
    if (isContextRequest(request)) {
      await this.answerContext(viewer, response);
      return;
    }
    this.forwarder.forwardRequest(viewer, request, response, checkedAt);
  }

  private async upgradeOnSite(
    slug: string,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    if (!isAllowedForViewer(viewerRequestOf(request))) {
      closeWithStatus(socket, HTTP_FORBIDDEN);
      return;
    }
    const site = await this.access.findSite(slug);
    if (!site) {
      closeWithStatus(socket, HTTP_NOT_FOUND);
      return;
    }
    const checkedAt = this.connections.markAccessCheck();
    const viewer = await this.access.findLiveViewer(
      readCookieFromHeader(request.headers.cookie, SITE_COOKIE),
      site,
    );
    if (!viewer) {
      closeWithStatus(socket, HTTP_FORBIDDEN);
      return;
    }
    this.forwarder.forwardUpgrade(viewer, request, socket, head, checkedAt);
  }

  private async enter(
    site: SiteEntity,
    request: Request,
    response: Response,
  ): Promise<void> {
    const ticket = readTicket(request);
    const arrival = await this.access.arrive(ticket, site);
    // The ticket is in this address, so it must not be kept or passed on.
    response.set({
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    if (!arrival.isAdmitted) {
      this.logger.warn(
        `Site ticket refused at ${site.slug}: ${arrival.reason}`,
      );
      response.redirect(this.refusedAddress('site-link'));
      return;
    }
    response.cookie(SITE_COOKIE, arrival.siteSessionToken, {
      ...SITE_COOKIE_OPTIONS,
      maxAge: SITE_SESSION_LIFETIME_MS,
    });
    response.redirect('/');
  }

  private async answerContext(
    viewer: SiteViewer,
    response: Response,
  ): Promise<void> {
    const context = await this.access.describeContext(viewer);
    // It names the person's other sites, so no cache may keep it past a revoke.
    response.set('cache-control', 'no-store');
    response.json(context);
  }

  private refuseAccess(request: Request, response: Response): void {
    if (!isPageNavigation(request)) {
      answerWithError(response, HTTP_FORBIDDEN, SITE_ACCESS_DENIED);
      return;
    }
    response.clearCookie(SITE_COOKIE, SITE_COOKIE_OPTIONS);
    response.redirect(this.refusedAddress('site-access'));
  }

  private refusedAddress(refusal: SiteRefusal): string {
    const address = new URL(HUB_PAGE_PATHS.refused, this.config.publicOrigin);
    address.searchParams.set(SIGN_IN_REFUSAL_QUERY, refusal);
    return address.href;
  }
}

function viewerRequestOf(request: IncomingMessage): ViewerRequest {
  return {
    method: request.method,
    target: request.url,
    upgrade: request.headers.upgrade,
    hasBody: hasRequestBody(request.headers),
  };
}

function pathOf(request: IncomingMessage): string {
  return new URL(request.url ?? '/', ADDRESS_BASE).pathname;
}

function isHubPathRequest(request: IncomingMessage, path: string): boolean {
  return request.method === HUB_PATH_METHOD && pathOf(request) === path;
}

function isEntryRequest(request: IncomingMessage): boolean {
  return isHubPathRequest(request, SITE_ENTRY_PATH);
}

function isContextRequest(request: IncomingMessage): boolean {
  return isHubPathRequest(request, SITE_CONTEXT_PATH);
}

function isOtherHubPath(request: IncomingMessage): boolean {
  return (
    pathOf(request).startsWith(HUB_PATH_PREFIX) &&
    !isEntryRequest(request) &&
    !isContextRequest(request)
  );
}

function readTicket(request: IncomingMessage): string {
  return (
    new URL(request.url ?? '/', ADDRESS_BASE).searchParams.get(
      SITE_TICKET_QUERY,
    ) ?? ''
  );
}

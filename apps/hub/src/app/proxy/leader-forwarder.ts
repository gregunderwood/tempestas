import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type ClientRequest,
  type IncomingMessage,
  request as requestFromLeader,
} from 'node:http';
import { isIPv6 } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Request, Response } from 'express';
import { HUB_CONFIG } from '../config/config.module';
import type { HubConfig } from '../config/hub-config';
import {
  buildLeaderHeaders,
  buildLeaderUpgradeHeaders,
  buildViewerHeaders,
  formatSwitchingProtocols,
} from './leader-headers';
import type { SiteViewer } from './site-access.service';
import { SiteConnectionsService } from './site-connections.service';
import { hasRequestBody } from './viewer-rule';
import {
  answerWithError,
  closeWithStatus,
  HTTP_BAD_GATEWAY,
  SITE_UNREACHABLE,
} from './site-refusals';

/** Passes a request the viewer rule and the access check have already let through on to the site's leader, and back. */
@Injectable()
export class LeaderForwarder {
  private readonly logger = new Logger(LeaderForwarder.name);

  constructor(
    @Inject(HUB_CONFIG) private readonly config: HubConfig,
    private readonly connections: SiteConnectionsService,
  ) {}

  forwardRequest(
    viewer: SiteViewer,
    request: Request,
    response: Response,
    checkedAt: number,
  ): void {
    const leaderRequest = requestFromLeader({
      host: viewer.site.leaderAddress,
      port: this.config.leaderPort,
      method: request.method,
      path: request.url,
      headers: buildLeaderHeaders(request.headers, this.leaderHost(viewer)),
    });
    const untrack = this.connections.track(
      viewer,
      () => {
        leaderRequest.destroy();
        response.destroy();
      },
      checkedAt,
    );
    response.on('close', () => {
      untrack();
      if (!response.writableFinished) {
        leaderRequest.destroy();
      }
    });
    leaderRequest.on('response', (leaderResponse) => {
      response.writeHead(
        leaderResponse.statusCode ?? HTTP_BAD_GATEWAY,
        buildViewerHeaders(leaderResponse.headers),
      );
      leaderResponse.pipe(response);
    });
    leaderRequest.on('error', (error) => {
      this.warnUnreachable(viewer, error);
      answerWithError(response, HTTP_BAD_GATEWAY, SITE_UNREACHABLE);
    });
    sendBodyOnward(request, leaderRequest);
  }

  forwardUpgrade(
    viewer: SiteViewer,
    request: IncomingMessage,
    viewerSocket: Duplex,
    viewerHead: Buffer,
    checkedAt: number,
  ): void {
    const leaderRequest = requestFromLeader({
      host: viewer.site.leaderAddress,
      port: this.config.leaderPort,
      method: request.method,
      path: request.url,
      headers: buildLeaderUpgradeHeaders(
        request.headers,
        this.leaderHost(viewer),
      ),
    });
    leaderRequest.on('upgrade', (leaderResponse, leaderSocket, leaderHead) => {
      const closeBoth = (): void => {
        viewerSocket.destroy();
        leaderSocket.destroy();
      };
      const untrack = this.connections.track(viewer, closeBoth, checkedAt);
      for (const end of [viewerSocket, leaderSocket]) {
        end.on('error', closeBoth);
        end.on('close', () => {
          untrack();
          closeBoth();
        });
      }
      viewerSocket.write(formatSwitchingProtocols(leaderResponse.headers));
      viewerSocket.write(leaderHead);
      leaderSocket.write(viewerHead);
      leaderSocket.pipe(viewerSocket);
      viewerSocket.pipe(leaderSocket);
    });
    leaderRequest.on('response', (leaderResponse) => {
      leaderResponse.resume();
      closeWithStatus(
        viewerSocket,
        leaderResponse.statusCode ?? HTTP_BAD_GATEWAY,
      );
    });
    leaderRequest.on('error', (error) => {
      this.warnUnreachable(viewer, error);
      closeWithStatus(viewerSocket, HTTP_BAD_GATEWAY);
    });
    viewerSocket.on('close', () => leaderRequest.destroy());
    leaderRequest.end();
  }

  private leaderHost(viewer: SiteViewer): string {
    const address = viewer.site.leaderAddress;
    const host = isIPv6(address) ? `[${address}]` : address;
    return `${host}:${this.config.leaderPort}`;
  }

  private warnUnreachable(viewer: SiteViewer, error: Error): void {
    this.logger.warn(
      `Could not reach the leader of ${viewer.site.slug}: ${error.message}`,
    );
  }
}

/**
 * Only the polling POST reaches here with a body, so it alone is piped, with its framing kept. Ending
 * every other request at once means no bytes a viewer sends can ever be read by the leader as a
 * request of their own.
 */
function sendBodyOnward(
  request: IncomingMessage,
  leaderRequest: ClientRequest,
): void {
  if (!hasRequestBody(request.headers)) {
    leaderRequest.end();
    return;
  }
  request.pipe(leaderRequest);
}

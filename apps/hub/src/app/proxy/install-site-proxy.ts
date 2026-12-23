import type { Server } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SitesFeed } from '../sites/sites-feed';
import { SiteRequestHandler } from './site-request-handler';

/**
 * Ahead of every parser and route, so a site's request reaches the leader untouched or not at all.
 * The hub's one socket of its own, the sites feed, answers only on the hub's address and path.
 */
export function installSiteProxy(app: NestExpressApplication): void {
  const handler = app.get(SiteRequestHandler);
  const feed = app.get(SitesFeed);
  app.use(handler.handleRequest.bind(handler));
  const server: Server = app.getHttpServer();
  server.on('upgrade', (request, socket, head) => {
    if (feed.isFeedUpgrade(request)) {
      feed.handleUpgrade(request, socket, head);
      return;
    }
    void handler.handleUpgrade(request, socket, head);
  });
}

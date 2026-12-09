import type { Server } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SiteRequestHandler } from './site-request-handler';

/** Ahead of every parser and route, so a site's request reaches the leader untouched or not at all. */
export function installSiteProxy(app: NestExpressApplication): void {
  const handler = app.get(SiteRequestHandler);
  app.use(handler.handleRequest.bind(handler));
  const server: Server = app.getHttpServer();
  server.on('upgrade', (request, socket, head) => {
    void handler.handleUpgrade(request, socket, head);
  });
}

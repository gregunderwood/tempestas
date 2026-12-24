import { Controller, Get } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { configureHubApp, HUB_APP_OPTIONS } from './hub-app';
import { SiteRequestHandler } from './proxy/site-request-handler';
import { SitesFeed } from './sites/sites-feed';

const ONE_REQUEST_A_MINUTE = { ttl: 60_000, limit: 1 };
const HTTP_OK = 200;
const HTTP_TOO_MANY_REQUESTS = 429;
const FIRST_VISITOR = '203.0.113.10';
const SECOND_VISITOR = '203.0.113.20';
const CADDY_ON_THE_COMPOSE_NETWORK = 'loopback, uniquelocal';
const PACKAGED_HUB_DEFAULT = 'loopback';
const LAN_CLIENT = '192.168.10.77';
const FIRST_HOP = 0;
const THIS_MACHINE = '127.0.0.1';
const NO_SITE_HERE = {
  handleRequest: (_request: unknown, _response: unknown, next: () => void) =>
    next(),
  handleUpgrade: () => undefined,
};
const NO_FEED_HERE = { isFeedUpgrade: () => false };

@Controller('probe')
class ProbeController {
  @Get()
  answer(): string {
    return 'ok';
  }
}

describe('the hub behind Caddy', () => {
  let app: NestExpressApplication;
  let probeUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([ONE_REQUEST_A_MINUTE])],
      controllers: [ProbeController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: SiteRequestHandler, useValue: NO_SITE_HERE },
        { provide: SitesFeed, useValue: NO_FEED_HERE },
      ],
    }).compile();
    app =
      moduleRef.createNestApplication<NestExpressApplication>(HUB_APP_OPTIONS);
    configureHubApp(app, CADDY_ON_THE_COMPOSE_NETWORK);
    await app.listen(0, '127.0.0.1');
    probeUrl = `${await app.getUrl()}/api/probe`;
  });

  afterAll(async () => {
    await app.close();
  });

  function requestAs(visitorAddress: string): Promise<number> {
    return fetch(probeUrl, {
      headers: { 'X-Forwarded-For': visitorAddress },
    }).then((response) => response.status);
  }

  it('throttles each visitor Caddy forwards on their own, not all of them as Caddy', async () => {
    expect(await requestAs(FIRST_VISITOR)).toBe(HTTP_OK);
    expect(await requestAs(FIRST_VISITOR)).toBe(HTTP_TOO_MANY_REQUESTS);
    expect(await requestAs(SECOND_VISITOR)).toBe(HTTP_OK);
  });
});

describe('a packaged hub with nothing in front of it', () => {
  async function trustsForwardingFrom(
    trustedProxies: string,
    peerAddress: string,
  ): Promise<boolean> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: SiteRequestHandler, useValue: NO_SITE_HERE },
        { provide: SitesFeed, useValue: NO_FEED_HERE },
      ],
    }).compile();
    const app =
      moduleRef.createNestApplication<NestExpressApplication>(HUB_APP_OPTIONS);
    configureHubApp(app, trustedProxies);
    // A test cannot connect from a LAN address, so it asks the peer check Express runs on each request.
    const isTrustedPeer = app
      .getHttpAdapter()
      .getInstance()
      .get('trust proxy fn') as (address: string, hop: number) => boolean;
    await app.close();
    return isTrustedPeer(peerAddress, FIRST_HOP);
  }

  it('ignores the X-Forwarded-For a LAN client sends, so it cannot pick its own throttle bucket', async () => {
    expect(await trustsForwardingFrom(PACKAGED_HUB_DEFAULT, LAN_CLIENT)).toBe(
      false,
    );
    expect(await trustsForwardingFrom(PACKAGED_HUB_DEFAULT, THIS_MACHINE)).toBe(
      true,
    );
    expect(
      await trustsForwardingFrom(CADDY_ON_THE_COMPOSE_NETWORK, LAN_CLIENT),
    ).toBe(true);
  });
});

import { type NestApplicationOptions, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { API_PREFIX } from './common/api-prefix';
import { installSiteProxy } from './proxy/install-site-proxy';
import { TLS_ALLOWED_PATH } from './proxy/tls-allowed.controller';

// Caddy, on the compose network or this machine, replaces any X-Forwarded-For a visitor sends.
const TRUSTED_PROXY_ADDRESSES = 'loopback, uniquelocal';

// A plain HTML form posts urlencoded, so only JSON bodies are parsed at all.
export const HUB_APP_OPTIONS: NestApplicationOptions = { bodyParser: false };

export function configureHubApp(app: NestExpressApplication): void {
  // Without it every visitor arrives from Caddy's address and shares one throttle bucket.
  app.set('trust proxy', TRUSTED_PROXY_ADDRESSES);
  installSiteProxy(app);
  app.setGlobalPrefix(API_PREFIX, { exclude: [TLS_ALLOWED_PATH] });
  app.useBodyParser('json');
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}

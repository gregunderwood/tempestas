import { type NestApplicationOptions, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { API_PREFIX } from './common/api-prefix';

// Caddy, on the compose network or this machine, replaces any X-Forwarded-For a visitor sends.
const TRUSTED_PROXY_ADDRESSES = 'loopback, uniquelocal';

// A plain HTML form posts urlencoded, so only JSON bodies are parsed at all.
export const HUB_APP_OPTIONS: NestApplicationOptions = { bodyParser: false };

export function configureHubApp(app: NestExpressApplication): void {
  // Without it every visitor arrives from Caddy's address and shares one throttle bucket.
  app.set('trust proxy', TRUSTED_PROXY_ADDRESSES);
  app.setGlobalPrefix(API_PREFIX);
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

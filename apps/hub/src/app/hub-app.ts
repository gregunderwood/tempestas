import { type NestApplicationOptions, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { API_PREFIX } from './common/api-prefix';

// A plain HTML form posts urlencoded, so only JSON bodies are parsed at all.
export const HUB_APP_OPTIONS: NestApplicationOptions = { bodyParser: false };

export function configureHubApp(app: NestExpressApplication): void {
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

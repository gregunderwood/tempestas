import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DEFAULT_SITE_ENVIRONMENT,
  SiteEnvironment,
  isSiteEnvironment,
} from '@tempestas/domain';

export const SITE_ENVIRONMENT_SETTING = 'TEMPESTAS_ENVIRONMENT';

export class SiteEnvironmentError extends Error {}

// Never guessed from a typo: a twin read as production skips the broker check that keeps it off real relays.
export function resolveSiteEnvironment(
  configuredEnvironment: string | undefined,
): SiteEnvironment {
  const environment = configuredEnvironment?.trim().toLowerCase();
  if (!environment) {
    return DEFAULT_SITE_ENVIRONMENT;
  }
  if (!isSiteEnvironment(environment)) {
    throw new SiteEnvironmentError(
      `${SITE_ENVIRONMENT_SETTING}="${configuredEnvironment}" is not an environment; use "${SiteEnvironment.Production}" or "${SiteEnvironment.Twin}".`,
    );
  }
  return environment;
}

export function readSiteEnvironment(config: ConfigService): SiteEnvironment {
  return resolveSiteEnvironment(config.get<string>(SITE_ENVIRONMENT_SETTING));
}

@Injectable()
export class SiteEnvironmentSetting {
  readonly environment: SiteEnvironment;

  constructor(config: ConfigService) {
    this.environment = readSiteEnvironment(config);
  }
}

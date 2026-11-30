import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PRODUCTION_ENVIRONMENT,
  isEnvironmentName,
  isVirtualEnvironment,
  type EnvironmentName,
} from '@tempestas/domain';

export const ENVIRONMENT_SETTING = 'TEMPESTAS_ENVIRONMENT';

export class EnvironmentNameError extends Error {}

// Never guessed from a typo: a name read as another skips the broker check that keeps it off real relays.
export function resolveEnvironmentName(
  configuredName: string | undefined,
): EnvironmentName {
  const name = configuredName?.trim();
  if (!name) {
    return PRODUCTION_ENVIRONMENT;
  }
  if (!isEnvironmentName(name)) {
    throw new EnvironmentNameError(
      `${ENVIRONMENT_SETTING}="${configuredName}" is not an environment name: ` +
        'use lowercase letters, digits and hyphens, starting with a letter, at most 32 characters.',
    );
  }
  return name;
}

@Injectable()
export class EnvironmentSetting {
  readonly name: EnvironmentName;

  constructor(config: ConfigService) {
    this.name = resolveEnvironmentName(config.get<string>(ENVIRONMENT_SETTING));
  }

  get isVirtual(): boolean {
    return isVirtualEnvironment(this.name);
  }
}

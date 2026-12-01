import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PRODUCTION_ENVIRONMENT,
  isEnvironmentName,
  isVirtualEnvironment,
  type EnvironmentName,
} from '@tempestas/domain';

export const ENVIRONMENT_SETTING = 'TEMPESTAS_ENVIRONMENT';
export const REPLAY_SETTING = 'TEMPESTAS_REPLAY';
const REPLAY_ON = '1';
const REPLAY_OFF = '0';

export class EnvironmentNameError extends Error {}
export class ReplaySettingError extends Error {}

// Never guessed from a typo: a misread name would skip or misdirect the broker check.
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

// A production server is never told its readings are recorded: it must never discount a real one.
export function resolveIsReplay(
  configuredReplay: string | undefined,
  environment: EnvironmentName,
): boolean {
  const replay = configuredReplay?.trim() || REPLAY_OFF;
  if (replay !== REPLAY_ON && replay !== REPLAY_OFF) {
    throw new ReplaySettingError(
      `${REPLAY_SETTING}="${configuredReplay}" is neither ${REPLAY_ON} nor ${REPLAY_OFF}.`,
    );
  }
  const isReplay = replay === REPLAY_ON;
  if (isReplay && !isVirtualEnvironment(environment)) {
    throw new ReplaySettingError(
      `${REPLAY_SETTING}=${REPLAY_ON} is set, and environment "${environment}" is real: only a virtual environment replays a recording.`,
    );
  }
  return isReplay;
}

@Injectable()
export class EnvironmentSetting {
  readonly name: EnvironmentName;
  readonly isReplay: boolean;

  constructor(config: ConfigService) {
    this.name = resolveEnvironmentName(config.get<string>(ENVIRONMENT_SETTING));
    this.isReplay = resolveIsReplay(
      config.get<string>(REPLAY_SETTING),
      this.name,
    );
  }

  get isVirtual(): boolean {
    return isVirtualEnvironment(this.name);
  }
}

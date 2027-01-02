import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  isLoopbackHost,
  readLanHostName,
  readShortHostName,
} from '@tempestas/machine-upgrade';
import { MILLISECONDS_PER_SECOND } from '../common/time-units';
import { DEFAULT_MQTT_URL } from '../hardware/mqtt-hardware.service';

const CODE_LIFETIME_SETTING = 'TEMPESTAS_JOIN_CODE_LIFETIME_SECONDS';
const UNUSED_LOGIN_LIFETIME_SETTING = 'TEMPESTAS_UNUSED_LOGIN_LIFETIME_SECONDS';
const LAN_HOST_NAME_SETTING = 'TEMPESTAS_LAN_HOST_NAME';
const LONGEST_LIFETIME_SECONDS = 15 * 60;

@Injectable()
export class AddMachineSettings {
  readonly codeLifetimeMilliseconds: number;
  /** How long a machine may hold its login, from using its code, without connecting. */
  readonly unusedLoginLifetimeMilliseconds: number;
  /** The leader's own node, which no machine may join as. */
  readonly ownNodeName: string;
  /** The name a new machine on the LAN finds this one by. */
  readonly lanHostName: string;
  /** The broker as another machine on the LAN reaches it. */
  readonly brokerUrl: string;

  constructor(config: ConfigService) {
    this.codeLifetimeMilliseconds =
      resolveLifetimeSeconds(config.get<string>(CODE_LIFETIME_SETTING)) *
      MILLISECONDS_PER_SECOND;
    this.unusedLoginLifetimeMilliseconds =
      resolveLifetimeSeconds(
        config.get<string>(UNUSED_LOGIN_LIFETIME_SETTING),
      ) * MILLISECONDS_PER_SECOND;
    this.ownNodeName = readShortHostName();
    this.lanHostName = config.get<string>(
      LAN_HOST_NAME_SETTING,
      readLanHostName(),
    );
    this.brokerUrl = buildLanBrokerUrl(
      config.get<string>('MQTT_URL', DEFAULT_MQTT_URL),
      this.lanHostName,
    );
  }
}

/** A setting can shorten a lifetime for a test, never lengthen it. */
export function resolveLifetimeSeconds(
  configuredSeconds: string | undefined,
): number {
  const seconds = Number(configuredSeconds);
  const isShorter = seconds > 0 && seconds < LONGEST_LIFETIME_SECONDS;
  return isShorter ? seconds : LONGEST_LIFETIME_SECONDS;
}

export function buildLanBrokerUrl(
  serverMqttUrl: string,
  lanHostName: string,
): string {
  const { protocol, hostname, port } = new URL(serverMqttUrl);
  const host = isLoopbackHost(hostname) ? lanHostName : hostname;
  return `${protocol}//${host}${port ? `:${port}` : ''}`;
}

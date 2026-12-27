import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isIP } from 'node:net';
import { hostname } from 'node:os';

const LOOPBACK_NAME = 'localhost';
const IPV6_BRACKETS = /^\[|\]$/g;

// A follower reads the leader's broker, so the broker's host is the leader's name.
@Injectable()
export class FollowedLeader {
  readonly name: string | null;

  constructor(@Inject(ConfigService) config: ConfigService) {
    this.name = readLeaderName(config.get<string>('MQTT_URL'), hostname());
  }
}

export function readLeaderName(
  brokerUrl: string | undefined,
  ownHostName: string,
): string | null {
  const host = readHost(brokerUrl);
  if (!host || isIP(host) !== 0) return null;
  const boxName = readBoxName(host);
  const isThisMachine =
    boxName === LOOPBACK_NAME || boxName === readBoxName(ownHostName);
  return isThisMachine ? null : boxName;
}

// The host alone: the rest of the address can carry the broker's login.
function readHost(brokerUrl: string | undefined): string | null {
  if (!brokerUrl || !URL.canParse(brokerUrl)) return null;
  return new URL(brokerUrl).hostname.replace(IPV6_BRACKETS, '');
}

function readBoxName(host: string): string {
  return host.split('.')[0].toLowerCase();
}

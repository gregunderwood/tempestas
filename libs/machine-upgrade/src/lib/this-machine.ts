import { isIPv4 } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';

const LOOPBACK_NAMES = new Set(['localhost', '::1', '[::1]']);
const LOOPBACK_IPV4_PREFIX = '127.';
const MULTICAST_DNS_SUFFIX = '.local';

export function isLoopbackHost(host: string): boolean {
  const name = host.toLowerCase();
  return (
    LOOPBACK_NAMES.has(name) ||
    (isIPv4(name) && name.startsWith(LOOPBACK_IPV4_PREFIX))
  );
}

export function isThisMachinesAddress(host: string): boolean {
  const name = host.toLowerCase();
  return (
    isLoopbackHost(name) ||
    name === hostname().toLowerCase() ||
    name === readLanHostName() ||
    listThisMachinesAddresses().includes(name)
  );
}

function listThisMachinesAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .map((address) => address.address.toLowerCase());
}

/** The name another machine on the LAN finds this one by, with no DNS set up. */
export function readLanHostName(ownHostName = hostname()): string {
  return `${readShortHostName(ownHostName)}${MULTICAST_DNS_SUFFIX}`;
}

/** What the install names this machine's own node. */
export function readShortHostName(ownHostName = hostname()): string {
  return ownHostName.toLowerCase().split('.')[0];
}

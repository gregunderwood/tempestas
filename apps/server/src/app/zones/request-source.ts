const IPV4_MAPPED_PREFIX = '::ffff:';
const UNKNOWN_SOURCE = 'unknown';

// An IPv4 client reaches a dual-stack socket as ::ffff:a.b.c.d; the log keeps the address people know.
export function describeRequestSource(address: string | undefined): string {
  if (!address) return UNKNOWN_SOURCE;
  return address.startsWith(IPV4_MAPPED_PREFIX)
    ? address.slice(IPV4_MAPPED_PREFIX.length)
    : address;
}

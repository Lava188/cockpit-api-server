import { Resolver } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { domainToASCII } from 'node:url';

export type AddressResolver = (host: string, signal: AbortSignal) => Promise<readonly string[]>;

export async function resolveAddresses(host: string, signal: AbortSignal): Promise<string[]> {
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const optional = async (lookup: Promise<string[]>) => {
      try {
        return await lookup;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENODATA') return [];
        throw error;
      }
    };
    const [ipv4, ipv6] = await Promise.all([optional(resolver.resolve4(host)), optional(resolver.resolve6(host))]);
    return [...ipv4, ...ipv6];
  } finally {
    cancel();
    signal.removeEventListener('abort', cancel);
  }
}

export function canonicalHost(host: string): string {
  // Apply IDNA before stripping the DNS root label, including Unicode dot equivalents.
  if (!host || /[\s:/?#@%\\[\]]/.test(host)) return '';
  const ascii = domainToASCII(host).toLowerCase().replace(/\.$/, '');
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(ascii)
    ? ascii : '';
}

const excludedV4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) excludedV4.addSubnet(address, prefix);

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const excludedV6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) excludedV6.addSubnet(address, prefix, 'ipv6');

export function isPublicAddress(address: string): boolean {
  if (typeof address !== 'string' || address.includes('%')) return false;
  const family = isIP(address);
  if (family === 4) return !excludedV4.check(address);
  // The global-unicast range excludes mapped/compatible, NAT64, ULA, link-local and multicast addresses.
  return family === 6 && globalV6.check(address, 'ipv6') && !excludedV6.check(address, 'ipv6');
}

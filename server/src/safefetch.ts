/** A fetch that can only reach public internet addresses (used for user-supplied MCP URLs). */
import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch as undiciFetch } from 'undici';

export class BlockedUrl extends Error {}

/** Only ordinary global unicast passes; loopback, LAN, link-local, CGNAT, NAT64 etc. do not. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const parsed = ipaddr.process(address); // unwraps IPv4-mapped IPv6
  return parsed.range() === 'unicast';
}

export function assertAllowedUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrl('That is not a valid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BlockedUrl('Only http and https URLs are allowed');
  if (url.username || url.password) throw new BlockedUrl('Credentials in the URL are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // IP literals skip DNS, so check them here.
  if (isIP(host) && !isPublicAddress(host)) throw new BlockedUrl('That address is not on the public internet');
  return url;
}

// The check runs inside the connection's own DNS lookup, so a name cannot resolve to
// a public address for the check and a private one for the connection (DNS rebinding).
const agent = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error, []);
        if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) {
          return callback(new BlockedUrl('That host resolves to a private address'), []);
        }
        if (options.all) return callback(null, addresses);
        callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    },
  },
  maxResponseSize: 5 * 1024 * 1024,
});

export async function safeFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const url = assertAllowedUrl(input);
  const { allowRedirect, ...rest } = init as RequestInit & { allowRedirect?: boolean };
  const res = await undiciFetch(url, {
    ...(rest as object),
    dispatcher: agent,
    redirect: 'manual',
    signal: init.signal ?? AbortSignal.timeout(30_000),
  });
  // Callers that follow redirects themselves must check each new address through here.
  if (!allowRedirect && res.status >= 300 && res.status < 400) throw new BlockedUrl('Redirects are not followed; use the final URL');
  return res as unknown as Response;
}

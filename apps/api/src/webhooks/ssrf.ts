import { lookup as dnsLookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

import { HttpError } from "../errors";

// Everything that is not the public internet: loopback, private, link-local (cloud metadata lives at
// 169.254.169.254), carrier NAT, documentation, multicast and reserved ranges.
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 127], // :: and ::1
  ["64:ff9b::", 96], // NAT64: embeds an IPv4 address
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4: embeds an IPv4 address
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

/** The IPv4 address inside an IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d) IPv6 address. */
function embeddedIpv4(ip: string): string | undefined {
  const dotted = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (dotted) return dotted[1];
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex) return undefined;
  const hi = parseInt(hex[1] ?? "0", 16);
  const lo = parseInt(hex[2] ?? "0", 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** True only for addresses on the public internet. Anything unparseable is treated as not public. */
export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, "ipv4");
  if (family !== 6) return false;
  const v4 = embeddedIpv4(ip);
  if (v4 !== undefined) return isIP(v4) === 4 && !blocked.check(v4, "ipv4");
  return !blocked.check(ip, "ipv6");
}

export type ResolveFn = (hostname: string) => Promise<string[]>;

const systemResolve: ResolveFn = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true }, (err, addresses) => (err ? reject(err) : resolve(addresses.map((a) => a.address))));
  });

export type UrlGuardOptions = {
  /** ALLOW_LOCAL_WEBHOOKS=1: skip the address checks (development only). */
  allowLocal: boolean;
  /** DNS resolver, replaceable in tests. */
  resolve?: ResolveFn;
};

/**
 * Check a webhook target before storing it: http(s) only, no credentials in the URL, and every address the
 * host resolves to must be public. Throws HttpError(400) otherwise.
 *
 * This is the early, friendly check. DNS can change afterwards, so delivery checks again at connect time
 * (`guardedLookup`), on the address actually dialled.
 */
export async function assertPublicUrl(raw: unknown, options: UrlGuardOptions): Promise<URL> {
  if (typeof raw !== "string" || raw.length > 2048) throw new HttpError(400, "InvalidUrl", "url must be a string");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "InvalidUrl", "url is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(400, "InvalidUrl", "url must use http or https");
  }
  if (url.username || url.password) throw new HttpError(400, "InvalidUrl", "url must not contain credentials");
  if (options.allowLocal) return url;

  // WHATWG URL parsing has already normalised forms such as 0x7f.1, 2130706433 and 017700000001 to dotted IPv4
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const refuse = () =>
    new HttpError(400, "ForbiddenUrl", "url points to a private, loopback or otherwise non-public address");
  if (isIP(host)) {
    if (!isPublicIp(host)) throw refuse();
    return url;
  }
  if (host === "localhost" || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host) || !host.includes(".")) {
    throw refuse();
  }
  let addresses: string[];
  try {
    addresses = await (options.resolve ?? systemResolve)(host);
  } catch {
    throw new HttpError(400, "InvalidUrl", "url host does not resolve");
  }
  if (addresses.length === 0) throw new HttpError(400, "InvalidUrl", "url host does not resolve");
  if (!addresses.every(isPublicIp)) throw refuse();
  return url;
}

/**
 * A `lookup` for http(s).request that fails unless every resolved address is public. Node dials one of the
 * addresses this returns, so the check is on the real connection target: a host that resolved to a public
 * address at registration and to 127.0.0.1 at delivery (DNS rebinding) is refused here.
 */
export function guardedLookup(allowLocal: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      const list = addresses as unknown as { address: string; family: number }[];
      if (list.length === 0 || (!allowLocal && !list.every((a) => isPublicIp(a.address)))) {
        const refused = Object.assign(new Error(`refused to connect to non-public address for ${hostname}`), {
          code: "ESSRF",
        });
        return callback(refused, "", 0);
      }
      if (options.all) return callback(null, list as never, 0);
      const first = list[0]!;
      callback(null, first.address, first.family);
    });
  };
}

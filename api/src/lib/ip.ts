import net from "node:net";

/**
 * Client addresses, reduced before they are stored or used as a key.
 * Sessions, consents and the audit log keep a network prefix (/24 or /64), never the full
 * address: enough to notice "another network", not enough to point at a household.
 */

/** `203.0.113.7` -> `203.0.113.0/24`; an IPv6 address -> its `/64`. Null when it is not an address. */
export function ipPrefix(ip: string | undefined | null): string | null {
  if (!ip) return null;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const address = mapped ? (mapped[1] ?? ip) : ip;
  if (net.isIPv4(address)) {
    const parts = address.split(".");
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (net.isIPv6(address)) {
    const [head = "", tail = ""] = address.toLowerCase().split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const groups = address.includes("::")
      ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
      : left;
    return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
  }
  return null;
}

/**
 * The key the in-memory limiter counts by: the full IPv4 address, or the /64 of an IPv6 one
 * (a phone on IPv6 changes the low bits freely).
 */
export function rateLimitKey(ip: string | undefined | null): string {
  if (!ip) return "unknown";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1]) return mapped[1];
  if (net.isIPv6(ip)) return ipPrefix(ip) ?? ip;
  return ip;
}

/** A user agent short enough to store and with nothing but printable ASCII. */
export function shortUserAgent(value: string | undefined | null): string | null {
  if (!value) return null;
  const clean = value.replace(/[^\x20-\x7e]/g, "").trim();
  return clean ? clean.slice(0, 200) : null;
}

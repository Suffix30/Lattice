/**
 * Target rules shared by the Run panel and the local scan runner.
 * One target per scan: an IPv4 address, an IPv4 CIDR range, or a hostname.
 */

export type Target =
  | { kind: "ip"; value: string; private: boolean }
  | { kind: "cidr"; value: string; base: string; prefix: number; private: boolean }
  | { kind: "host"; value: string; private: false };

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Smallest range each engine accepts. The built-in scanner probes every address itself. */
export const MIN_PREFIX = { builtin: 24, nmap: 16, bbot: 16 } as const;

export function isPrivate(ip: string): boolean {
  const m = ip.match(/^(\d+)\.(\d+)\./);
  if (!m) return /^(fe80:|fc|fd|::1$)/i.test(ip);
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Whether an address is on the public internet, so an online lookup could say anything about
 * it. Private, loopback, link-local, CGNAT, documentation, multicast and other reserved
 * addresses are not: a lookup service has nothing on them, and sending them leaks your network.
 */
export function isPublicIp(ip: string): boolean {
  const value = ip.trim().toLowerCase();
  if (isPrivate(value)) return false;
  if (IPV4.test(value)) {
    const [a, b, c] = value.split(".").map(Number);
    return !(
      a === 0 ||
      a >= 224 ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (!value.includes(":")) return false;
  return !/^(::$|::ffff:|ff|2001:db8:|2001:0db8:|64:ff9b:)/.test(value);
}

export function parseTarget(
  input: string,
): { ok: true; target: Target } | { ok: false; error: string } {
  const value = input.trim().toLowerCase();
  if (!value)
    return { ok: false, error: "Enter an address, a range like 192.168.1.0/24, or a domain." };
  if (value.startsWith("-")) return { ok: false, error: "A target can't start with a dash." };

  if (IPV4.test(value)) {
    const reason = unscannable(value);
    if (reason) return { ok: false, error: reason };
    return { ok: true, target: { kind: "ip", value, private: isPrivate(value) } };
  }

  const cidr = value.match(/^([\d.]+)\/(\d{1,2})$/);
  if (cidr) {
    const prefix = Number(cidr[2]);
    if (!IPV4.test(cidr[1]) || prefix > 32)
      return { ok: false, error: "That range isn't a valid IPv4 CIDR." };
    const base = networkOf(cidr[1], prefix);
    const reason = unscannable(base) ?? unscannable(lastOf(base, prefix));
    if (reason) return { ok: false, error: reason };
    // A range counts as private only when its first and last address both are.
    const priv = isPrivate(base) && isPrivate(lastOf(base, prefix));
    return {
      ok: true,
      target: { kind: "cidr", value: `${base}/${prefix}`, base, prefix, private: priv },
    };
  }

  if (HOSTNAME.test(value)) return { ok: true, target: { kind: "host", value, private: false } };
  return { ok: false, error: "Use an IPv4 address, a CIDR range, or a domain name." };
}

/**
 * Addresses that aren't hosts you can scan. 0.x.x.x means "this computer" to the OS
 * (0.0.0.0 is not "everything"), and 224+ are multicast, reserved or broadcast.
 */
function unscannable(ip: string): string | null {
  const first = Number(ip.split(".")[0]);
  if (first === 0) {
    return "0.x.x.x isn't a real target: your computer treats it as itself. For this PC use 127.0.0.1; for your network use its range, like 192.168.1.0/24.";
  }
  if (first >= 224) {
    return "That's a multicast, reserved or broadcast address, not a host. Use a host or your network's range.";
  }
  return null;
}

export function toInt(ip: string): number {
  return ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

export function fromInt(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
}

function mask(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

export function networkOf(ip: string, prefix: number): string {
  return fromInt((toInt(ip) & mask(prefix)) >>> 0);
}

function lastOf(base: string, prefix: number): string {
  return fromInt((toInt(base) | (~mask(prefix) >>> 0)) >>> 0);
}

/** Usable host addresses in a range (skips network and broadcast for /30 and wider). */
export function hostsIn(base: string, prefix: number): string[] {
  const start = toInt(base);
  const size = 2 ** (32 - prefix);
  if (size <= 2) return Array.from({ length: size }, (_, i) => fromInt(start + i));
  return Array.from({ length: size - 2 }, (_, i) => fromInt(start + i + 1));
}

/**
 * Opt-in exposure lookup for a single public IP, from Shodan's free InternetDB
 * (no API key). It sends that one IP to the service and returns what Shodan last saw:
 * open ports, software (CPEs), hostnames, tags, and known CVEs. Only ever called on an
 * explicit "check" action — never for a whole scan automatically.
 */
import { isPublicIp } from "@/lib/scan/target";

export type Enrichment = {
  ip: string;
  ports: number[];
  cpes: string[];
  hostnames: string[];
  tags: string[];
  vulns: string[];
  at: number;
};

function empty(ip: string): Enrichment {
  return { ip, ports: [], cpes: [], hostnames: [], tags: [], vulns: [], at: Date.now() };
}

export async function enrichIp(ip: string): Promise<Enrichment | null> {
  // Never send a private or reserved address out: there is nothing to learn, only a leak.
  if (!isPublicIp(ip)) return null;
  try {
    const res = await fetch(`https://internetdb.shodan.io/${encodeURIComponent(ip.trim())}`, {
      signal: AbortSignal.timeout(12_000),
    });
    // InternetDB answers 404 for an IP it has never seen — that's "nothing known", not an error.
    if (res.status === 404) return empty(ip);
    if (!res.ok) return null;
    const d = (await res.json()) as Record<string, unknown>;
    const list = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    const nums = (v: unknown): number[] =>
      Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
    return {
      ip: typeof d.ip === "string" ? d.ip : ip,
      ports: nums(d.ports),
      cpes: list(d.cpes),
      hostnames: list(d.hostnames),
      tags: list(d.tags),
      vulns: list(d.vulns),
      at: Date.now(),
    };
  } catch {
    return null;
  }
}

/** A short, human label for a CPE string like "cpe:/a:nginx:nginx:1.18.0". */
export function cpeLabel(cpe: string): string {
  const parts = cpe.replace(/^cpe:\/?/, "").split(":");
  // parts: [part, vendor, product, version, ...]
  const product = parts[2] ?? parts[1] ?? cpe;
  const version = parts[3];
  return version ? `${product} ${version}` : product;
}

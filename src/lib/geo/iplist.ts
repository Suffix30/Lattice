/**
 * A plain list of IP addresses → located hosts for the globe/map. Bring IPs from anywhere (a
 * scan, a lookup service, a scope file) and map them. Each is placed to the city where the
 * city database or an online lookup knows it (see place.ts), and to its country otherwise.
 */
import { cdnOf } from "@/lib/geo/cdn";
import { isIp } from "@/lib/geo/geoip";
import { placeAll, type FinePlacer } from "@/lib/geo/place";
import type { GeoHost } from "@/lib/geo/types";

const MAX_ENTRIES = 5000;

export type IpEntry = { ip: string; ports: number[]; label?: string };

function asPort(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/** Pull an IP (and optional port/label) from one line: "1.2.3.4", "1.2.3.4:443", "1.2.3.4, 443, web". */
function parseLine(line: string): IpEntry | null {
  const t = line.trim();
  if (!t || t.startsWith("#")) return null;
  const ports: number[] = [];
  const rest: string[] = [];
  let ip: string | null = null;
  for (const token of t.split(/[\s,;]+/).filter(Boolean)) {
    if (!ip) {
      if (isIp(token)) {
        ip = token;
        continue;
      }
      // IPv4 with a port, "1.2.3.4:443"
      const v4 = token.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
      if (v4 && isIp(v4[1])) {
        ip = v4[1];
        const p = asPort(v4[2]);
        if (p) ports.push(p);
        continue;
      }
      // IPv6 with a port, "[2606:4700::1111]:443"
      const v6 = token.match(/^\[(.+)\]:(\d{1,5})$/);
      if (v6 && isIp(v6[1])) {
        ip = v6[1];
        const p = asPort(v6[2]);
        if (p) ports.push(p);
        continue;
      }
      continue;
    }
    const p = asPort(token);
    if (p) ports.push(p);
    else rest.push(token);
  }
  if (!ip) return null;
  return { ip, ports, label: rest.length ? rest.join(" ").slice(0, 60) : undefined };
}

/** Collapse a text list into one entry per IP, merging ports. */
export function parseIpList(text: string): IpEntry[] {
  const byIp = new Map<string, IpEntry>();
  for (const line of text.split(/\r?\n/)) {
    if (byIp.size >= MAX_ENTRIES) break;
    const e = parseLine(line);
    if (!e) continue;
    const cur = byIp.get(e.ip);
    if (cur) {
      for (const p of e.ports) if (!cur.ports.includes(p)) cur.ports.push(p);
      if (!cur.label && e.label) cur.label = e.label;
    } else {
      byIp.set(e.ip, e);
    }
  }
  return [...byIp.values()];
}

/** True when the text is mostly bare IP addresses — not JSON, XML, or a coordinate CSV. */
export function looksLikeIpList(text: string): boolean {
  const head = text.slice(0, 200_000).trim();
  if (!head || head[0] === "{" || head[0] === "[" || head[0] === "<") return false;
  const lines = head
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (!lines.length) return false;
  const sample = lines.slice(0, 500);
  const ipLines = sample.filter((l) => parseLine(l)).length;
  return ipLines >= 1 && ipLines / sample.length >= 0.7;
}

export type IpListResult = { hosts: GeoHost[]; unplaceable: number; total: number };

/** Place a list of IPs and turn them into hosts for the map. */
export async function geolocateIpList(
  entries: IpEntry[],
  fine?: FinePlacer,
): Promise<IpListResult> {
  const places = await placeAll(
    entries.map((e) => e.ip),
    fine,
  );
  const hosts: GeoHost[] = [];
  let unplaceable = 0;
  for (const e of entries) {
    const p = places.get(e.ip);
    if (!p) {
      unplaceable += 1;
      continue;
    }
    const cdn = cdnOf(e.ip, { ports: e.ports, org: p.org }) ?? undefined;
    hosts.push({
      id: `geo:${e.ip}`,
      ip: e.ip,
      lat: p.lat,
      lon: p.lon,
      label: e.label ?? e.ip,
      ...(p.city ? { city: p.city } : {}),
      ...(p.region ? { region: p.region } : {}),
      country: p.cc,
      ...(p.org ? { org: p.org } : {}),
      precision: p.source === "country" ? "country" : "city",
      ...(cdn ? { cdn } : {}),
      ports: e.ports.sort((a, b) => a - b),
    });
  }
  return { hosts, unplaceable, total: entries.length };
}

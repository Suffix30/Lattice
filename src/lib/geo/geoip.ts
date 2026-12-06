import binUrl from "@/lib/geo/ip-country.bin?url";
import bin6Url from "@/lib/geo/ip6-country.bin?url";
import metaRaw from "@/lib/geo/ip-country-meta.json";
import { isPrivate } from "@/lib/scan/target";

/**
 * Offline IP → country-centroid lookup for IPv4 and IPv6, bundled with the page: the fallback
 * for addresses the city database and online lookups don't place (see place.ts). A host lands
 * at its country's centre. Data: DB-IP IP-to-Country Lite (CC BY 4.0, https://db-ip.com).
 * Each table loads on demand. IPv6 is matched on its top 64 bits (enough for country level).
 */
export type IpLocation = { cc: string; lat: number; lon: number };

const meta = metaRaw as IpLocation[];

type Db4 = { n: number; starts: Uint32Array; ends: Uint32Array; cc: Uint16Array };
type Db6 = { n: number; starts: BigUint64Array; ends: BigUint64Array; cc: Uint16Array };
let db4: Db4 | null = null;
let db6: Db6 | null = null;
let loading4: Promise<Db4 | null> | null = null;
let loading6: Promise<Db6 | null> | null = null;

async function ensure4(): Promise<Db4 | null> {
  if (db4) return db4;
  if (!loading4)
    loading4 = fetch(binUrl)
      .then((r) => r.arrayBuffer())
      .then((ab) => {
        const n = new DataView(ab).getUint32(0, true);
        db4 = {
          n,
          starts: new Uint32Array(ab, 4, n),
          ends: new Uint32Array(ab, 4 + n * 4, n),
          cc: new Uint16Array(ab, 4 + n * 8, n),
        };
        return db4;
      })
      .catch(() => null);
  return loading4;
}

async function ensure6(): Promise<Db6 | null> {
  if (db6) return db6;
  if (!loading6)
    loading6 = fetch(bin6Url)
      .then((r) => r.arrayBuffer())
      .then((ab) => {
        const n = new DataView(ab).getUint32(0, true);
        db6 = {
          n,
          starts: new BigUint64Array(ab, 8, n),
          ends: new BigUint64Array(ab, 8 + n * 8, n),
          cc: new Uint16Array(ab, 8 + n * 16, n),
        };
        return db6;
      })
      .catch(() => null);
  return loading6;
}

function toInt4(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  let n = 0;
  for (const part of p) {
    const v = Number(part);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

/** Top 64 bits of an IPv6 address, or null if it can't be parsed. */
function toHi6(ip: string): bigint | null {
  const s = ip.split("%")[0]; // drop zone id
  if (!s.includes(":") || s.includes(".")) return null; // skip v4-mapped
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  let groups: string[];
  if (tail === undefined) groups = h;
  else {
    const t = tail ? tail.split(":") : [];
    if (h.length + t.length > 8) return null;
    groups = [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  }
  if (groups.length !== 8) return null;
  let v = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g || "0")) return null;
    v = (v << 16n) + BigInt(parseInt(g || "0", 16));
  }
  return v >> 64n;
}

/** Whether a string is an IPv4 or IPv6 address Lattice can work with. */
export function isIp(s: string): boolean {
  return toInt4(s) != null || toHi6(s) != null;
}

/** Where a public IP is, or null for private, reserved or unknown addresses. */
export async function geolocate(ip: string): Promise<IpLocation | null> {
  const value = ip.trim();
  if (isPrivate(value)) return null;

  if (value.includes(":")) {
    const hi = toHi6(value);
    if (hi == null) return null;
    const d = await ensure6();
    if (!d) return null;
    let lo = 0;
    let hiIdx = d.n - 1;
    let ans = -1;
    while (lo <= hiIdx) {
      const mid = (lo + hiIdx) >> 1;
      if (d.starts[mid] <= hi) {
        ans = mid;
        lo = mid + 1;
      } else hiIdx = mid - 1;
    }
    if (ans < 0 || hi > d.ends[ans]) return null;
    return meta[d.cc[ans]] ?? null;
  }

  const v = toInt4(value);
  if (v == null) return null;
  const d = await ensure4();
  if (!d) return null;
  let lo = 0;
  let hi = d.n - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (d.starts[mid] <= v) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (ans < 0 || v > d.ends[ans]) return null;
  return meta[d.cc[ans]] ?? null;
}

/** A small deterministic offset so many hosts in one country don't stack on one pixel. */
export function jitter(ip: string, base: number, scale = 1.6): number {
  let h = 2166136261;
  for (let i = 0; i < ip.length; i++) {
    h ^= ip.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return base + (((h >>> 0) % 1000) / 1000 - 0.5) * scale;
}

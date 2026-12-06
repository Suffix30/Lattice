/**
 * Telling CDN and proxy addresses apart. An address on a CDN's edge is where the provider
 * answers, not where the site runs: placed on the map, it is the provider's city. Three signs
 * mark one: the provider's published ranges, BBOT's tags on the name or address (cdn-*, waf-*),
 * and the organisation an online lookup names.
 *
 * The last two are weaker. Some providers sell plain servers as well as a CDN (BBOT tags a
 * Gcore VPS cdn-gcore, a Microsoft address cdn-github), so a tag counts only for a provider
 * that runs nothing but edges, and a tag or an organisation never marks an address with
 * ports an edge doesn't answer on (SSH, mail, DNS…): that is a server.
 */

type Range4 = { start: number; end: number };
type Range6 = { hi: bigint; bits: number };

// Published by the providers: https://www.cloudflare.com/ips/ and
// https://api.fastly.com/public-ip-list. Vercel's edge answers from one shared block.
const RANGES: Record<string, string[]> = {
  Cloudflare: [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
  ],
  Fastly: [
    "23.235.32.0/20",
    "43.249.72.0/22",
    "103.244.50.0/24",
    "103.245.222.0/23",
    "103.245.224.0/24",
    "104.156.80.0/20",
    "140.248.64.0/18",
    "140.248.128.0/17",
    "146.75.0.0/17",
    "151.101.0.0/16",
    "157.52.64.0/18",
    "167.82.0.0/17",
    "167.82.128.0/20",
    "167.82.160.0/20",
    "167.82.224.0/20",
    "172.111.64.0/18",
    "185.31.16.0/22",
    "199.27.72.0/21",
    "199.232.0.0/16",
    "2a04:4e40::/32",
    "2a04:4e42::/32",
  ],
  Vercel: ["76.76.21.0/24"],
};

function v4(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  let n = 0;
  for (const part of p) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    n = n * 256 + Number(part);
  }
  return n;
}

/** The top 64 bits of an IPv6 address (every range here is a /64 or wider). */
function v6hi(ip: string): bigint | null {
  const s = ip.toLowerCase().split("%")[0];
  if (!s.includes(":") || s.includes(".")) return null;
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  if (tail === undefined && h.length !== 8) return null;
  if (h.length + t.length > 8) return null;
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  let v = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    v = (v << 16n) + BigInt(parseInt(g, 16));
  }
  return v >> 64n;
}

const table4: { name: string; r: Range4 }[] = [];
const table6: { name: string; r: Range6 }[] = [];
for (const [name, list] of Object.entries(RANGES)) {
  for (const cidr of list) {
    const [base, len] = cidr.split("/");
    const bits = Number(len);
    if (base.includes(":")) {
      const hi = v6hi(base);
      if (hi != null) table6.push({ name, r: { hi, bits } });
    } else {
      const start = v4(base);
      if (start == null) continue;
      const size = 2 ** (32 - bits);
      table4.push({ name, r: { start, end: start + size - 1 } });
    }
  }
}

/** The CDN whose published range an address is in, if any. */
export function cdnByRange(ip: string): string | null {
  const a = v4(ip.trim());
  if (a != null) return table4.find((t) => a >= t.r.start && a <= t.r.end)?.name ?? null;
  const hi = v6hi(ip.trim());
  if (hi == null) return null;
  for (const t of table6) {
    const shift = BigInt(64 - t.r.bits);
    if (hi >> shift === t.r.hi >> shift) return t.name;
  }
  return null;
}

const NAMES: [RegExp, string][] = [
  [/cloudflare/i, "Cloudflare"],
  [/akamai/i, "Akamai"],
  [/fastly/i, "Fastly"],
  [/cloudfront/i, "CloudFront"],
  [/incapsula|imperva/i, "Imperva"],
  [/sucuri/i, "Sucuri"],
  [/stackpath|highwinds/i, "StackPath"],
  [/edgecast|edgio|limelight/i, "Edgio"],
  [/cdn77|datacamp/i, "CDN77"],
  [/bunny/i, "Bunny"],
  [/vercel/i, "Vercel"],
  [/netlify/i, "Netlify"],
  [/azure front ?door|azureedge/i, "Azure Front Door"],
  [/google.*(cdn|front ?end)/i, "Google"],
];

const pretty = (raw: string): string =>
  NAMES.find(([re]) => re.test(raw))?.[1] ?? raw.charAt(0).toUpperCase() + raw.slice(1);

/** Providers whose addresses are only ever edges: a tag naming one of them can be believed. */
const EDGE_ONLY = new Set([
  "Cloudflare",
  "Akamai",
  "Fastly",
  "CloudFront",
  "Imperva",
  "Sucuri",
  "StackPath",
  "Edgio",
  "CDN77",
  "Bunny",
]);

/** The edge-only CDN BBOT's tags name (cdn-cloudflare, waf-akamai, cloudflare-ip and the like). */
export function cdnByTags(tags: readonly string[] | undefined): string | null {
  for (const tag of tags ?? []) {
    const t = tag.toLowerCase();
    const m = t.match(/^(?:cdn|waf)-(.+)$/);
    const name = m ? pretty(m[1]) : null;
    if (name && EDGE_ONLY.has(name)) return name;
    const named = NAMES.find(([re]) => re.test(t));
    if (named && EDGE_ONLY.has(named[1]) && /-(ip|cdn|waf)$/.test(t)) return named[1];
  }
  return null;
}

/** The ports a CDN edge answers on: web, and Cloudflare's other proxied web ports. */
const EDGE_PORTS = new Set([
  80, 443, 8080, 8443, 2052, 2053, 2082, 2083, 2086, 2087, 2095, 2096, 8880,
]);

/** True when every open port is one an edge answers on (or none is known). */
export function onlyEdgePorts(ports: Iterable<number>): boolean {
  for (const p of ports) if (!EDGE_PORTS.has(p)) return false;
  return true;
}

/**
 * The CDN an address belongs to, from every sign there is. A published range is enough on its
 * own; a tag or an organisation only for an address whose ports an edge would answer on.
 */
export function cdnOf(
  ip: string,
  sign: { tags?: readonly string[]; ports?: Iterable<number>; org?: string },
): string | null {
  const byRange = cdnByRange(ip);
  if (byRange) return byRange;
  if (!onlyEdgePorts(sign.ports ?? [])) return null;
  return cdnByTags(sign.tags) ?? cdnByOrg(sign.org);
}

/** The CDN an organisation name (from an online lookup) belongs to. */
export function cdnByOrg(org: string | undefined): string | null {
  if (!org) return null;
  return NAMES.find(([re]) => re.test(org))?.[1] ?? null;
}

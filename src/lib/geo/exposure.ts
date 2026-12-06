import { cleanGraph } from "@/lib/graph/clean";
import { cleanScanText } from "@/lib/text";
import type { Fact, GraphData, GraphLink, GraphNode } from "@/lib/graph/types";
import type { GeoHost } from "@/lib/geo/types";
import { jitter } from "@/lib/geo/geoip";

/**
 * Read an internet-exposure export — Shodan, Censys, or a generic CSV — into located
 * hosts for the map plus a graph. These carry their own coordinates, so no GeoIP lookup
 * is needed. Shodan `shodan download`/export JSON, Censys hosts JSON, or ip,lat,lon,port CSV.
 */
export type ExposureResult =
  | { ok: true; source: string; note: string; geo: GeoHost[]; graph: GraphData }
  | { ok: false; error: string };

type Agg = {
  ip: string;
  lat?: number;
  lon?: number;
  city?: string;
  country?: string;
  org?: string;
  hostname?: string;
  ports: Set<number>;
  tech: Set<string>;
  vulns: Set<string>;
};

const MAX = 8_000_000;

export function looksLikeExposure(text: string): boolean {
  const t = text.replace(/^\uFEFF/, "").trimStart();
  if (t.startsWith("{") || t.startsWith("[")) {
    const head = t.slice(0, 6000);
    if (/"ip_str"\s*:/.test(head)) return true; // Shodan
    if (/"ip"\s*:/.test(head) && /("services"\s*:|"coordinates"\s*:|"location"\s*:)/.test(head))
      return true; // Censys
    return false;
  }
  const first = (t.split(/\r?\n/)[0] ?? "").toLowerCase();
  return (
    /(^|,)\s*(lat|latitude)\s*(,|$)/.test(first) &&
    /(lon|lng|longitude)/.test(first) &&
    /ip/.test(first)
  );
}

function num(v: unknown): number | undefined {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

function records(text: string): unknown[] {
  const t = text.replace(/^\uFEFF/, "").trim();
  try {
    const v = JSON.parse(t);
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") {
      const anyV = v as Record<string, unknown>;
      // Censys search results wrap matches in result.hits / hits.
      for (const key of ["hits", "matches", "data", "results"]) {
        const inner = (anyV.result as Record<string, unknown> | undefined)?.[key] ?? anyV[key];
        if (Array.isArray(inner)) return inner;
      }
      return [v];
    }
  } catch {
    /* fall through to NDJSON */
  }
  const out: unknown[] = [];
  for (const line of t.split(/\r?\n/)) {
    const s = line.trim();
    if (s.startsWith("{")) {
      try {
        out.push(JSON.parse(s));
      } catch {
        /* skip */
      }
    }
  }
  return out;
}

function take(agg: Map<string, Agg>, ip: string): Agg {
  let a = agg.get(ip);
  if (!a) {
    a = { ip, ports: new Set(), tech: new Set(), vulns: new Set() };
    agg.set(ip, a);
  }
  return a;
}

function vulnList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  if (v && typeof v === "object") return Object.keys(v as object);
  return [];
}

/** Read an export. Every string in the result is clean (see src/lib/text.ts). */
export function parseExposure(raw: string): ExposureResult {
  return cleanExposure(readExposure(raw));
}

const one = (s: string | undefined): string | undefined =>
  typeof s === "string" ? cleanScanText(s) : s;

function cleanExposure(result: ExposureResult): ExposureResult {
  if (!result.ok) return result;
  return {
    ...result,
    source: cleanScanText(result.source),
    note: cleanScanText(result.note),
    geo: result.geo.map((g) => ({
      ...g,
      id: cleanScanText(g.id),
      ip: cleanScanText(g.ip),
      label: cleanScanText(g.label),
      city: one(g.city),
      country: one(g.country),
      org: one(g.org),
      notes: g.notes?.map((n) => cleanScanText(n)),
    })),
    graph: cleanGraph(result.graph),
  };
}

function readExposure(raw: string): ExposureResult {
  const text = raw.replace(/^\uFEFF/, "");
  if (text.length > MAX)
    return { ok: false, error: "That export is too large. Split it into smaller files." };

  // CSV path.
  if (
    !text.trimStart().startsWith("{") &&
    !text.trimStart().startsWith("[") &&
    looksLikeExposure(text)
  ) {
    return fromCsv(text);
  }

  const rows = records(text);
  if (!rows.length) return { ok: false, error: "No Shodan or Censys records found in that text." };

  const agg = new Map<string, Agg>();
  let source = "Exposure data";
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.ip_str === "string") {
      source = "Shodan export";
      readShodan(r, take(agg, r.ip_str));
    } else if (typeof r.ip === "string") {
      source = "Censys export";
      readCensys(r, take(agg, r.ip));
    }
  }
  if (!agg.size) return { ok: false, error: "Those records had no IP addresses to draw." };
  return build([...agg.values()], source);
}

function readShodan(r: Record<string, unknown>, a: Agg) {
  const loc = (r.location as Record<string, unknown>) ?? {};
  a.lat ??= num(loc.latitude);
  a.lon ??= num(loc.longitude);
  a.country ??= (loc.country_code as string) || (loc.country_name as string) || undefined;
  a.city ??= (loc.city as string) || undefined;
  a.org ??= (r.org as string) || (r.isp as string) || undefined;
  const hostnames = r.hostnames as string[] | undefined;
  if (hostnames?.length) a.hostname ??= hostnames[0];
  const port = num(r.port);
  if (port) a.ports.add(port);
  const product = r.product as string | undefined;
  if (product) a.tech.add([product, r.version].filter(Boolean).join(" "));
  for (const v of vulnList(r.vulns)) a.vulns.add(v);
}

function readCensys(r: Record<string, unknown>, a: Agg) {
  const loc = (r.location as Record<string, unknown>) ?? {};
  const coords = (loc.coordinates as Record<string, unknown>) ?? {};
  a.lat ??= num(coords.latitude) ?? num(loc.latitude);
  a.lon ??= num(coords.longitude) ?? num(loc.longitude);
  a.country ??= (loc.country_code as string) || (loc.country as string) || undefined;
  a.city ??= (loc.city as string) || undefined;
  const asn = r.autonomous_system as Record<string, unknown> | undefined;
  a.org ??= (asn?.name as string) || undefined;
  const names = (r.dns as Record<string, unknown> | undefined)?.names as string[] | undefined;
  if (names?.length) a.hostname ??= names[0];
  const services = r.services as Record<string, unknown>[] | undefined;
  for (const s of services ?? []) {
    const port = num(s.port);
    if (port) a.ports.add(port);
    const sw = s.software as Record<string, unknown>[] | undefined;
    const name = (s.service_name as string) || (sw?.[0]?.product as string);
    if (name) a.tech.add(String(name));
  }
}

function fromCsv(text: string): ExposureResult {
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const col = (names: string[]) => header.findIndex((h) => names.includes(h));
  const ipC = col(["ip", "ip_str", "ip_address", "address"]);
  const latC = col(["lat", "latitude"]);
  const lonC = col(["lon", "lng", "long", "longitude"]);
  const portC = col(["port", "ports"]);
  const ccC = col(["country", "country_code", "cc"]);
  const orgC = col(["org", "organization", "isp", "as_name"]);
  if (ipC < 0 || latC < 0 || lonC < 0)
    return { ok: false, error: "That CSV needs ip, latitude and longitude columns." };
  const agg = new Map<string, Agg>();
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    const ip = cells[ipC]?.trim();
    if (!ip) continue;
    const a = take(agg, ip);
    a.lat ??= num(cells[latC]);
    a.lon ??= num(cells[lonC]);
    if (ccC >= 0) a.country ??= cells[ccC]?.trim() || undefined;
    if (orgC >= 0) a.org ??= cells[orgC]?.trim() || undefined;
    if (portC >= 0)
      for (const p of (cells[portC] ?? "").split(/[;\s]+/)) {
        const n = num(p);
        if (n) a.ports.add(n);
      }
  }
  if (!agg.size) return { ok: false, error: "No rows with an IP in that CSV." };
  return build([...agg.values()], "CSV export");
}

function build(hosts: Agg[], source: string): ExposureResult {
  const geo: GeoHost[] = [];
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  let noLoc = 0;

  for (const h of hosts) {
    const label = h.hostname || h.ip;
    const ports = [...h.ports].sort((a, b) => a - b);
    const notes = h.vulns.size ? [...h.vulns].slice(0, 6).map((v) => `${v} reported`) : undefined;

    if (h.lat != null && h.lon != null) {
      geo.push({
        id: `geo:${h.ip}`,
        ip: h.ip,
        lat: jitter(h.ip, h.lat, 0.4),
        lon: jitter(`${h.ip}x`, h.lon, 0.4),
        label,
        city: h.city,
        country: h.country,
        org: h.org,
        ports,
        notes,
      });
    } else noLoc += 1;

    const hostId = `ip:${h.ip}`;
    const facts: Fact[] = [];
    const push = (k: string, v?: string | number) => {
      if (v != null && v !== "") facts.push({ k, v: String(v) });
    };
    push("Address", h.ip);
    if (h.hostname) push("Hostname", h.hostname);
    push("Country", h.country);
    push("City", h.city);
    push("Org", h.org);
    if (h.vulns.size) push("CVEs", [...h.vulns].join(", "));
    nodes.push({
      id: hostId,
      label: clip(label, 42),
      kind: "host",
      zone: h.country || "Internet",
      role: h.org || "Host",
      summary: `${label}${h.city || h.country ? ` in ${[h.city, h.country].filter(Boolean).join(", ")}` : ""}, from ${source}.`,
      facts,
      tags: h.country ? [h.country.toLowerCase()] : [],
    });

    for (const p of ports) {
      const portId = `port:${h.ip}:${p}`;
      nodes.push({
        id: portId,
        label: `${p}/tcp`,
        kind: "port",
        zone: h.country || "Internet",
        role: "Open port",
        summary: `Port ${p} was open on ${label}.`,
        facts: [{ k: "Host", v: h.ip }],
        tags: [],
      });
      links.push({ source: hostId, target: portId, label: "open" });
    }
    for (const t of h.tech) {
      const techId = `tech:${h.ip}:${t.toLowerCase()}`;
      nodes.push({
        id: techId,
        label: clip(t, 42),
        kind: "tech",
        zone: "Software",
        role: "Technology",
        summary: `${t} on ${label}.`,
        facts: [],
        tags: [],
      });
      links.push({ source: hostId, target: techId, label: "runs" });
    }
    for (const v of h.vulns) {
      const vId = `finding:${h.ip}:${v}`;
      nodes.push({
        id: vId,
        label: clip(v, 42),
        kind: "finding",
        zone: h.country || "Internet",
        role: "Reported vulnerable",
        summary: `${v} reported on ${label}.`,
        facts: [{ k: "Source", v: source }],
        tags: ["cve"],
      });
      links.push({ source: hostId, target: vId, label: "flags" });
    }
  }

  const noteParts = [`${geo.length} located ${geo.length === 1 ? "host" : "hosts"}`];
  const countries = new Set(geo.map((g) => g.country).filter(Boolean));
  if (countries.size)
    noteParts.push(`${countries.size} ${countries.size === 1 ? "country" : "countries"}`);
  if (noLoc) noteParts.push(`${noLoc} without a location`);

  return {
    ok: true,
    source,
    note: noteParts.join(" · "),
    geo,
    graph: {
      title: source,
      kicker: `${hosts.length} hosts · drawn in Lattice`,
      nodes,
      links,
    },
  };
}

function clip(v: string, max: number): string {
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

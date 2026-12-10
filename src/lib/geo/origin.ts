/**
 * Finding the real server behind a CDN, the part that needs no network: which names in a scan
 * sit behind a CDN, and which addresses the scan already holds that might be their real
 * server. The checks themselves run on the server (origin.server.ts).
 */
import { hostRows } from "@/lib/graph/hosttable";
import type { GraphData } from "@/lib/graph/types";
import { cdnByRange, cdnByTags, onlyEdgePorts } from "@/lib/geo/cdn";
import { publicHosts } from "@/lib/geo/from-graph";

/** Most names checked in one go (more are checked in turns), and most addresses tried. */
export const MAX_FRONTED = 25;
/** Most names behind a CDN listed from one scan. */
export const MAX_LISTED = 500;
export const MAX_CANDIDATES = 200;

const NAME = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export type OriginTargets = {
  /** Names whose addresses are a CDN's, so their place on the map is the CDN's. */
  fronted: { name: string; cdn: string }[];
  /** Public addresses in the scan that are not a CDN's: each might be a real server. */
  candidates: string[];
  /** Names and addresses left out because the scope rules exclude them. */
  leftOut?: number;
};

/** The targets without anything the scope rules take out: those are never contacted. */
export function withoutExcluded(
  t: OriginTargets,
  excluded: (value: string) => boolean,
): OriginTargets {
  const fronted = t.fronted.filter((f) => !excluded(f.name));
  const candidates = t.candidates.filter((ip) => !excluded(ip));
  const leftOut = t.fronted.length - fronted.length + (t.candidates.length - candidates.length);
  return { fronted, candidates, leftOut: leftOut || undefined };
}

export function originTargets(graph: GraphData): OriginTargets {
  const tagsById = new Map(graph.nodes.map((n) => [n.id, n.tags]));
  const factsById = new Map(graph.nodes.map((n) => [n.id, n.facts]));
  // BBOT says what is in scope: then only those names are looked into, not a CDN's own name
  // servers or a third party's login page the scan passed on the way.
  const scoped = graph.nodes.some((n) => n.tags.includes("in-scope"));
  const fronted: OriginTargets["fronted"] = [];
  for (const r of hostRows(graph)) {
    if (r.isIp || !NAME.test(r.address.toLowerCase())) continue;
    const tags = tagsById.get(r.id) ?? [];
    if (scoped && !tags.includes("in-scope")) continue;
    const resolved =
      factsById
        .get(r.id)
        ?.find((f) => f.k === "Addresses")
        ?.v.split(/,\s*/)
        .filter(Boolean) ?? [];
    const addresses = [...new Set([...r.names, ...resolved])];
    const cdn =
      addresses.map((a) => cdnByRange(a)).find((c): c is string => c != null) ??
      (onlyEdgePorts(r.ports) ? cdnByTags(tags) : null);
    if (cdn) fronted.push({ name: r.address.toLowerCase(), cdn });
    if (fronted.length >= MAX_LISTED) break;
  }
  // The scan's own addresses that are not a CDN's, for names in the same domains: a scan that
  // passed a cloud provider's login page shouldn't send that provider the target's name.
  const domains = new Set(fronted.map((f) => apexOf(f.name)));
  const candidates = publicHosts(graph)
    .filter((h) => !h.cdn && (h.label === h.ip || domains.has(apexOf(h.label))))
    .map((h) => h.ip)
    .slice(0, MAX_CANDIDATES);
  return { fronted, candidates };
}

/** A name's registered domain, near enough: example.com, or example.co.uk. */
export function apexOf(name: string): string {
  const parts = name.toLowerCase().replace(/\.$/, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const second = parts[parts.length - 2];
  const short =
    parts[parts.length - 1].length === 2 && /^(co|com|net|org|ac|gov|edu)$/.test(second);
  return parts.slice(short ? -3 : -2).join(".");
}

/** Names that often point straight at the real server, past the CDN. */
export const ORIGIN_GUESSES = [
  "origin",
  "origin-www",
  "direct",
  "direct-connect",
  "backend",
  "www2",
  "old",
  "dev",
  "staging",
  "cpanel",
  "webmail",
  "mail",
  "ftp",
  "smtp",
  "admin",
];

/** The single addresses an SPF record allows to send mail: often the web server too. */
export function spfAddresses(txt: string): string[] {
  if (!/^v=spf1\b/i.test(txt.trim())) return [];
  const out: string[] = [];
  for (const m of txt.matchAll(/\bip[46]:([0-9a-f.:]+)(?:\/(\d{1,3}))?/gi)) {
    const ip = m[1].toLowerCase();
    const bits = m[2] == null ? null : Number(m[2]);
    if (bits == null || bits === 32 || bits === 128) out.push(ip);
  }
  return out;
}

/** The text of a page's <title>, tidied, or "" when it has none. */
export function titleOf(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]{0,400}?)<\/title>/i);
  return m
    ? m[1]
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&quot;/g, '"')
        // Last, so "&amp;quot;" stays "&quot;" instead of becoming a quote.
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim()
    : "";
}

/** Whether a certificate's names (its subjectaltname list) cover a host name. */
export function certCovers(altNames: string, name: string): boolean {
  const want = name.toLowerCase();
  for (const raw of altNames.split(/,\s*/)) {
    const m = raw.match(/^DNS:(.+)$/i);
    if (!m) continue;
    const n = m[1].toLowerCase();
    if (n === want) return true;
    if (n.startsWith("*.")) {
      const rest = n.slice(2);
      const dot = want.indexOf(".");
      if (dot > 0 && want.slice(dot + 1) === rest) return true;
    }
  }
  return false;
}

/** What one check found: a real server of `name` at `ip`, and why it is believed. */
export type OriginHit = {
  name: string;
  ip: string;
  /** Where the address came from: the scan, an MX or SPF record, or a guessed name. */
  via: string;
  evidence: string[];
  /** 2: one sign (the certificate, or the same page); 4: both. */
  score: number;
};

export type OriginReport = {
  hits: OriginHit[];
  /** What got in the way, in words: DNS records that couldn't be read, say. */
  notes: string[];
  /** How many names, addresses and checks were tried. */
  names: number;
  candidates: number;
  checks: number;
};

/**
 * Hidden links: hosts that share a certificate, a front page, a favicon or a TLS setup (JARM)
 * belong together even when nothing in DNS says so. A name behind a CDN that shares one with
 * an address outside the CDN points at its possible real server.
 *
 * The fingerprints are facts on a site (or a port, for nmap), read from what the scanners
 * already recorded: httpx (`-tls-grab`, `-hash sha256`, `-favicon`, `-jarm`), nmap's
 * ssl-cert script, BBOT's HTTP responses and Lattice's own scanner. Nothing here goes online.
 */
import { cdnByRange, cdnByTags } from "@/lib/geo/cdn";
import type { Fact, GraphData, GraphLink, GraphNode } from "@/lib/graph/types";

export type LookKind = "cert" | "page" | "favicon" | "jarm";

/** Each fingerprint: the fact it is kept as, the link it draws, and how to say it. */
export const LOOKS: Record<LookKind, { fact: string; link: string; noun: string }> = {
  cert: { fact: "Certificate SHA-1", link: "same certificate", noun: "certificate" },
  page: { fact: "Page SHA-256", link: "same page", noun: "front page" },
  favicon: { fact: "Favicon hash", link: "same favicon", noun: "favicon" },
  jarm: { fact: "JARM", link: "same TLS setup", noun: "TLS setup (JARM)" },
};
const KINDS = Object.keys(LOOKS) as LookKind[];
const LINK_LABELS = new Set(KINDS.map((k) => LOOKS[k].link));

/** Whether a link is one of these (drawn dashed, and redrawn whenever the map changes). */
export const isLookAlikeLink = (label: string) => LINK_LABELS.has(label);

export type Marks = Partial<Record<LookKind, string>>;

const hex = (v: unknown) => (typeof v === "string" ? v.replace(/[\s:]/g, "").toLowerCase() : "");
/** The SHA-256 of nothing: every empty page has it, so it says nothing. */
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** A fingerprint, if it is a well-formed one worth comparing. */
export function cleanMark(kind: LookKind, value: unknown): string | null {
  if (kind === "favicon") {
    const v = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
    // 0 is the hash httpx gives a missing favicon.
    return /^-?\d{1,12}$/.test(v.trim()) && Number(v) !== 0 ? v.trim() : null;
  }
  const v = hex(value);
  if (kind === "cert") return /^[0-9a-f]{40}$/.test(v) ? v : null;
  if (kind === "page") return /^[0-9a-f]{64}$/.test(v) && v !== EMPTY_SHA256 ? v : null;
  // A JARM of all zeros means nothing answered with TLS.
  return /^[0-9a-f]{62}$/.test(v) && /[1-9a-f]/.test(v) ? v : null;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;

/**
 * The fingerprints in a web record: Lattice's own fields (cert_sha1, body_sha256, favicon,
 * jarm) or httpx's JSON shape (tls.fingerprint_hash.sha1, hash.body_sha256, favicon,
 * jarm_hash), which BBOT's HTTP responses share.
 */
export function marksOf(data: Rec | null): Marks {
  if (!data) return {};
  const tls = rec(data.tls);
  const hash = rec(data.hash);
  const raw: Record<LookKind, unknown> = {
    cert: data.cert_sha1 ?? rec(tls?.fingerprint_hash)?.sha1,
    page: data.body_sha256 ?? hash?.body_sha256,
    favicon: data.favicon ?? data.favicon_mmh3,
    jarm: data.jarm ?? data.jarm_hash,
  };
  const out: Marks = {};
  for (const kind of KINDS) {
    const v = cleanMark(kind, raw[kind]);
    if (v) out[kind] = v;
  }
  return out;
}

/** The marks as facts. */
export function marksAsFacts(marks: Marks): Fact[] {
  return KINDS.filter((k) => marks[k]).map((k) => ({ k: LOOKS[k].fact, v: marks[k]! }));
}

/** The host a site, port or host node belongs to, if it is on the map. */
function hostIdOf(node: GraphNode, ids: Set<string>): string | null {
  const at = (host: string) => {
    const h = host.toLowerCase().replace(/^\[|\]$/g, "");
    return [`ip:${h}`, `dns:${h}`].find((id) => ids.has(id)) ?? null;
  };
  if (node.id.startsWith("ip:") || node.id.startsWith("dns:")) return node.id;
  if (node.id.startsWith("web:")) {
    try {
      return at(new URL(node.id.slice(4)).hostname);
    } catch {
      return null;
    }
  }
  const port = node.id.match(/^port:(.+):\d{1,5}\/(?:tcp|udp)$/);
  return port ? at(port[1]) : null;
}

export type LookGroup = {
  kind: LookKind;
  value: string;
  /** The hosts that share it, by node id. */
  hosts: string[];
  /** How many of them are told apart by DNS (a name and its own address count once). */
  apart: number;
  /** Too many to draw: a shared default page or a CDN's own certificate. */
  big: boolean;
};

/** Most hosts in one group that are linked; past this the shared thing is a default. */
export const MAX_GROUP = 40;

/** Name and address that DNS already ties together are one; the rest are told apart. */
function togetherness(graph: GraphData): (id: string) => string {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let at = id;
    while (parent.has(at) && parent.get(at) !== at) at = parent.get(at)!;
    return at;
  };
  for (const l of graph.links) {
    if (l.label !== "resolves") continue;
    const a = find(l.source);
    const b = find(l.target);
    if (a !== b) parent.set(a, b);
  }
  return find;
}

/** Hosts that share a fingerprint, where DNS doesn't already tie them together. */
export function lookGroups(graph: GraphData): LookGroup[] {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const byMark = new Map<string, { kind: LookKind; value: string; hosts: Set<string> }>();
  for (const node of graph.nodes) {
    for (const kind of KINDS) {
      const value = node.facts.find((f) => f.k === LOOKS[kind].fact)?.v;
      if (!value) continue;
      const host = hostIdOf(node, ids);
      if (!host) continue;
      const key = `${kind}\u0000${value}`;
      const g = byMark.get(key) ?? { kind, value, hosts: new Set<string>() };
      g.hosts.add(host);
      byMark.set(key, g);
    }
  }
  const together = togetherness(graph);
  const groups: LookGroup[] = [];
  for (const g of byMark.values()) {
    if (g.hosts.size < 2) continue;
    const hosts = [...g.hosts].sort();
    const apart = new Set(hosts.map(together)).size;
    if (apart < 2) continue;
    groups.push({ kind: g.kind, value: g.value, hosts, apart, big: hosts.length > MAX_GROUP });
  }
  const order = { cert: 0, page: 1, favicon: 2, jarm: 3 };
  return groups.sort((a, b) => order[a.kind] - order[b.kind] || b.hosts.length - a.hosts.length);
}

/**
 * The map with a dashed link between hosts that share a fingerprint: one host of each group
 * DNS ties together, joined in a line, so a group of ten draws nine links, not forty-five.
 * Earlier such links are dropped first, so this can run again after anything is added.
 */
export function withLookAlikes(graph: GraphData): GraphData {
  const kept = graph.links.filter((l) => !isLookAlikeLink(l.label));
  const base = { ...graph, links: kept };
  const together = togetherness(base);
  const seen = new Set(kept.map((l) => `${l.source}\u0000${l.target}`));
  const added: GraphLink[] = [];
  for (const g of lookGroups(base)) {
    if (g.big) continue;
    const firsts = new Map<string, string>();
    for (const h of g.hosts) if (!firsts.has(together(h))) firsts.set(together(h), h);
    const line = [...firsts.values()];
    for (let i = 1; i < line.length; i += 1) {
      const [source, target] = [line[i - 1], line[i]];
      if (seen.has(`${source}\u0000${target}`) || seen.has(`${target}\u0000${source}`)) continue;
      seen.add(`${source}\u0000${target}`);
      added.push({ source, target, label: LOOKS[g.kind].link });
    }
  }
  if (!added.length && kept.length === graph.links.length) return graph;
  return { ...graph, links: [...kept, ...added] };
}

/** The addresses a host is at: its own, or the ones its name resolved to. */
function addressesOf(node: GraphNode): string[] {
  if (node.id.startsWith("ip:")) return [node.id.slice(3)];
  return (
    node.facts
      .find((f) => f.k === "Addresses")
      ?.v.split(/,\s*/)
      .filter(Boolean) ?? []
  );
}

/** The CDN a host sits behind, if any. */
function cdnOf(node: GraphNode, graph: GraphData): string | null {
  const own = addressesOf(node);
  const linked = graph.links
    .filter((l) => l.label === "resolves" && l.source === node.id && l.target.startsWith("ip:"))
    .map((l) => l.target.slice(3));
  for (const ip of [...own, ...linked]) {
    const cdn = cdnByRange(ip);
    if (cdn) return cdn;
  }
  return cdnByTags(node.tags);
}

export type OriginLead = {
  /** The host outside the CDN, by node id. */
  hostId: string;
  /** The names behind a CDN it shares a fingerprint with. */
  fronted: string[];
  cdn: string;
  kind: LookKind;
};

/**
 * Hosts outside a CDN that share a certificate, front page or favicon with a name behind one:
 * possibly the real server the CDN hides. A TLS setup alone is too common to say so.
 */
export function originLeads(graph: GraphData, groups = lookGroups(graph)): OriginLead[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const leads = new Map<string, OriginLead>();
  for (const g of groups) {
    if (g.kind === "jarm" || g.big) continue;
    const behind: { id: string; cdn: string }[] = [];
    const outside: string[] = [];
    for (const id of g.hosts) {
      const node = byId.get(id);
      if (!node) continue;
      const cdn = cdnOf(node, graph);
      if (cdn) behind.push({ id, cdn });
      else if (addressesOf(node).length) outside.push(id);
    }
    if (!behind.length) continue;
    for (const hostId of outside) {
      const have = leads.get(hostId);
      const names = behind.map((b) => b.id.replace(/^(dns|ip):/, ""));
      if (have) {
        have.fronted = [...new Set([...have.fronted, ...names])];
        continue;
      }
      leads.set(hostId, { hostId, fronted: names, cdn: behind[0].cdn, kind: g.kind });
    }
  }
  return [...leads.values()];
}

/** What a host shares, for its details: each fingerprint and the other hosts that have it. */
export function sharedBy(
  hostId: string,
  groups: LookGroup[],
): { kind: LookKind; others: string[] }[] {
  return groups
    .filter((g) => g.hosts.includes(hostId))
    .map((g) => ({ kind: g.kind, others: g.hosts.filter((h) => h !== hostId) }));
}

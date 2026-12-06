/**
 * A map to hand to a teammate: the hosts, what was found on them and where they are, as one
 * file Lattice opens with Import. Before it is written, what shouldn't travel is taken out:
 *
 * - hosts marked or ruled out of scope, with their ports, pages and findings;
 * - your own connection: the machine the scan ran from ("you are here"), addresses you looked
 *   up by hand or placed with "Locate my connection", and the line saying where a scan ran.
 *
 * Names you gave hosts, scope marks and rules go with it if you choose; statuses and notes only
 * if you choose that too (they are your working notes). Counts of what goes and what was left
 * out are shown before saving.
 */
import { dict, own, ownDict } from "@/lib/dict";
import { VERSION } from "@/lib/diagnostics";
import type { GeoHost } from "@/lib/geo/types";
import { findingRows, hostRows, type HostFinding, type HostRow } from "@/lib/graph/hosttable";
import { addressFromId, type Labels } from "@/lib/graph/labels";
import { isNote, type Notes } from "@/lib/graph/notes";
import type { ScopeMap } from "@/lib/graph/scope";
import type { GraphData, GraphLink, GraphNode } from "@/lib/graph/types";
import { cleanScanText } from "@/lib/text";
import { isRecord, isString } from "@/lib/storage";

export const SHARE_KIND = "lattice-share";
const SHARE_VERSION = 1;
export const SHARE_MAX_CHARS = 64_000_000;

export type ShareBundle = {
  kind: typeof SHARE_KIND;
  version: number;
  app: string;
  at: number;
  title: string;
  graph: GraphData;
  geo: GeoHost[];
  labels: Labels;
  scope: ScopeMap;
  rules: string;
  notes: Notes;
};

export type ShareChoices = { names: boolean; scope: boolean; notes: boolean };

export type ShareCounts = {
  hosts: number;
  findings: number;
  placed: number;
  names: number;
  marks: number;
  notes: number;
  /** Hosts left out because they are out of scope. */
  outOfScope: number;
  /** The machine the scan ran from, left out. */
  self: number;
  /** Addresses placed by hand (lookups, your own connection), left out. */
  lookups: number;
};

const hostOf = (n: GraphNode) => (n.kind === "host" ? addressFromId(n.id) : null);
const fact = (n: GraphNode, k: string) => n.facts.find((f) => f.k === k)?.v;

/** The address part of a web origin, `https://www.example.com:8443` → `www.example.com`. */
function originHost(id: string): string | null {
  const m = id.match(/^web:[a-z]+:\/\/(\[[^\]]+\]|[^/:]+)/i);
  return m ? m[1].replace(/^\[|\]$/g, "").toLowerCase() : null;
}

/**
 * The map with out-of-scope hosts and your own machine taken out, and everything that only
 * hung off them: their ports, pages and findings, and whatever is left with no link at all.
 */
export function redactGraph(
  graph: GraphData,
  scope: ScopeMap,
): { graph: GraphData; removed: Set<string>; outOfScope: number; self: number } {
  const removed = new Set<string>();
  let outOfScope = 0;
  let self = 0;
  for (const n of graph.nodes) {
    const addr = hostOf(n);
    if (!addr) continue;
    if (n.tags.includes("self")) {
      removed.add(addr.toLowerCase());
      self++;
    } else if (own(scope, addr) === "out") {
      removed.add(addr.toLowerCase());
      outOfScope++;
    }
  }
  const gone = (n: GraphNode): boolean => {
    const addr = hostOf(n);
    if (addr) return removed.has(addr.toLowerCase());
    if (n.kind === "port") {
      const m = n.id.match(/^port:(.+):\d+(?:\/\w+)?$/);
      if (m && removed.has(m[1].toLowerCase())) return true;
    }
    if (n.kind === "web") {
      const h = originHost(n.id);
      if (h && removed.has(h)) return true;
    }
    if (n.kind === "finding") {
      const h = fact(n, "Host");
      if (h && removed.has(h.toLowerCase())) return true;
    }
    return false;
  };
  const keep = new Set(graph.nodes.filter((n) => !gone(n)).map((n) => n.id));
  let links = graph.links.filter((l) => keep.has(l.source) && keep.has(l.target));
  // What hung off a removed host through a link of its own, with nothing kept on the other
  // side, goes too: a node that had links and now has none.
  const linkedBefore = new Set(graph.links.flatMap((l) => [l.source, l.target]));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  for (;;) {
    const linkedNow = new Set(links.flatMap((l) => [l.source, l.target]));
    let dropped = false;
    for (const id of keep) {
      const n = byId.get(id);
      if (n?.kind === "host") continue;
      if (linkedBefore.has(id) && !linkedNow.has(id)) {
        keep.delete(id);
        dropped = true;
      }
    }
    if (!dropped) break;
    links = links.filter((l) => keep.has(l.source) && keep.has(l.target));
  }
  const nodes = graph.nodes.filter((n) => keep.has(n.id));
  // The hosts a big run keeps beside the drawing go by the same rule, and a kept host loses
  // the names and pages of hosts taken out.
  let hosts: HostRow[] | undefined;
  if (graph.hosts) {
    hosts = [];
    for (const r of graph.hosts) {
      const addr = r.address.toLowerCase();
      if (removed.has(addr)) continue;
      if (own(scope, r.address) === "out") {
        removed.add(addr);
        outOfScope++;
        continue;
      }
      hosts.push(r);
    }
    hosts = hosts.map((r) => ({
      ...r,
      names: r.names.filter((x) => !removed.has(x.toLowerCase()) && own(scope, x) !== "out"),
      web: r.web.filter((w) => {
        const h = originHost(`web:${w}`);
        return !h || !removed.has(h);
      }),
    }));
  }
  return {
    graph: {
      ...graph,
      // Where a scan ran ("BBOT on WSL · kali …") is about you, not the target.
      kicker: "Shared from Lattice",
      nodes,
      links,
      ...(hosts ? { hosts } : {}),
    },
    removed,
    outOfScope,
    self,
  };
}

/** The bundle to save, and the counts to show before saving it. */
export function makeShare(opts: {
  title: string;
  graph: GraphData;
  geo: GeoHost[];
  labels: Labels;
  /** The effective scope: hand marks and rules together. */
  scope: ScopeMap;
  /** The hand marks alone, to send when scope is chosen. */
  marks: ScopeMap;
  rules: string;
  notes: Notes;
  choices: ShareChoices;
  now?: number;
}): { bundle: ShareBundle; counts: ShareCounts } {
  const { graph, removed, outOfScope, self } = redactGraph(opts.graph, opts.scope);
  const rows = hostRows(graph);
  const kept = new Set(
    graph.nodes.map((n) => hostOf(n)?.toLowerCase()).filter((a): a is string => Boolean(a)),
  );
  for (const r of rows) kept.add(r.address.toLowerCase());
  const lookups = opts.geo.filter((g) => g.lookup).length;
  const removedGeo = (g: GeoHost) =>
    Boolean(g.lookup) || own(opts.scope, g.ip) === "out" || removed.has(g.ip.toLowerCase());
  // A kept address can carry the name of a host that was taken out (a name marked out of
  // scope that resolves to it): it goes by its address instead.
  const geo = opts.geo
    .filter((g) => !removedGeo(g))
    .map((g) => ({
      ...g,
      dim: undefined,
      label: removed.has(g.label.toLowerCase()) ? g.ip : g.label,
    }));
  for (const g of geo) kept.add(g.ip.toLowerCase());
  const only = <T>(table: Record<string, T>, pick: (key: string) => boolean) => {
    const out = dict<T>();
    for (const [k, v] of Object.entries(table)) if (pick(k)) out[k] = v;
    return out;
  };
  const isKept = (k: string) => kept.has(k.toLowerCase());
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const labels = opts.choices.names ? only(opts.labels, isKept) : dict<string>();
  const scope = opts.choices.scope ? only(opts.marks, isKept) : dict<"in" | "out">();
  const notes = opts.choices.notes
    ? only(opts.notes, (k) => isKept(k) || nodeIds.has(k))
    : dict<Notes[string]>();
  const bundle: ShareBundle = {
    kind: SHARE_KIND,
    version: SHARE_VERSION,
    app: VERSION,
    at: opts.now ?? Date.now(),
    title: opts.title,
    graph,
    geo,
    labels,
    scope,
    rules: opts.choices.scope ? opts.rules : "",
    notes,
  };
  return {
    bundle,
    counts: {
      hosts: rows.length,
      findings: findingRows(graph, rows).length,
      placed: geo.length,
      names: Object.keys(labels).length,
      marks: Object.keys(scope).length,
      notes: Object.keys(notes).length,
      outOfScope,
      self,
      lookups,
    },
  };
}

export function shareFileName(title: string, now = new Date()): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "map";
  return `lattice-share-${slug}-${now.toISOString().slice(0, 10)}.json`;
}

/** Quick test before parsing: is this text a shared map? */
export function looksLikeShare(text: string): boolean {
  return /^\s*\{\s*"kind"\s*:\s*"lattice-share"/.test(text.slice(0, 200));
}

const clean = (v: unknown, max = 500) => (isString(v) ? cleanScanText(v).slice(0, max) : "");

const ports = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((p): p is number => Number.isInteger(p) && p > 0 && p < 65536) : [];

const texts = (v: unknown, max: number, count: number): string[] =>
  Array.isArray(v)
    ? v
        .filter(isString)
        .map((x) => clean(x, max))
        .slice(0, count)
    : [];

function portTable(v: unknown, max: number): Record<number, string> {
  const out: Record<number, string> = {};
  if (!isRecord(v)) return out;
  for (const [k, val] of Object.entries(v)) {
    const p = Number(k);
    if (Number.isInteger(p) && p > 0 && p < 65536 && isString(val)) out[p] = clean(val, max);
  }
  return out;
}

function readNode(v: unknown): GraphNode | null {
  if (!isRecord(v) || !isString(v.id) || !isString(v.kind)) return null;
  const kinds = ["host", "port", "web", "tech", "finding", "mail", "net"];
  if (!kinds.includes(v.kind)) return null;
  const facts = Array.isArray(v.facts)
    ? v.facts
        .filter((f): f is { k: string; v: string } => isRecord(f) && isString(f.k) && isString(f.v))
        .map((f) => ({ k: clean(f.k, 80), v: clean(f.v, 2000) }))
    : [];
  const node: GraphNode = {
    id: v.id.slice(0, 2000),
    label: clean(v.label, 200),
    kind: v.kind as GraphNode["kind"],
    zone: clean(v.zone, 80),
    role: clean(v.role, 200),
    summary: clean(v.summary, 4000),
    facts,
    tags: Array.isArray(v.tags)
      ? v.tags
          .filter(isString)
          .map((t) => clean(t, 80))
          .slice(0, 12)
      : [],
  };
  if (Array.isArray(v.ports)) node.ports = ports(v.ports);
  if (isRecord(v.services)) node.services = portTable(v.services, 200);
  return node;
}

function readFinding(v: unknown): HostFinding | null {
  if (!isRecord(v) || !isString(v.id)) return null;
  return {
    id: v.id.slice(0, 2000),
    title: clean(v.title, 500),
    severity: clean(v.severity, 20).toUpperCase(),
    detail: clean(v.detail, 4000),
    ...(Array.isArray(v.cves) ? { cves: texts(v.cves, 40, 50) } : {}),
    ...(isString(v.url) ? { url: clean(v.url, 2000) } : {}),
    ...(isString(v.port) ? { port: clean(v.port, 20) } : {}),
  };
}

function readHostRow(v: unknown): HostRow | null {
  if (!isRecord(v) || !isString(v.id) || !isString(v.address)) return null;
  return {
    id: v.id.slice(0, 2000),
    address: clean(v.address, 300),
    isIp: v.isIp === true,
    label: clean(v.label, 200),
    names: texts(v.names, 300, 500),
    ports: ports(v.ports),
    services: portTable(v.services, 200),
    ...(isRecord(v.protocols) ? { protocols: portTable(v.protocols, 10) } : {}),
    web: texts(v.web, 2000, 500),
    titles: texts(v.titles, 500, 50),
    findings: (Array.isArray(v.findings) ? v.findings : [])
      .map(readFinding)
      .filter((f): f is HostFinding => f !== null),
  };
}

function readGeo(v: unknown): GeoHost | null {
  if (!isRecord(v) || !isString(v.ip) || !isString(v.id)) return null;
  if (typeof v.lat !== "number" || typeof v.lon !== "number") return null;
  if (
    !Number.isFinite(v.lat) ||
    !Number.isFinite(v.lon) ||
    Math.abs(v.lat) > 90 ||
    Math.abs(v.lon) > 180
  )
    return null;
  return {
    id: v.id.slice(0, 200),
    ip: clean(v.ip, 100),
    lat: v.lat,
    lon: v.lon,
    label: clean(v.label, 200),
    ...(isString(v.city) ? { city: clean(v.city, 100) } : {}),
    ...(isString(v.region) ? { region: clean(v.region, 100) } : {}),
    ...(isString(v.country) ? { country: clean(v.country, 100) } : {}),
    ...(isString(v.org) ? { org: clean(v.org, 200) } : {}),
    ...(v.precision === "city" || v.precision === "country" ? { precision: v.precision } : {}),
    ...(isString(v.cdn) ? { cdn: clean(v.cdn, 60) } : {}),
    ...(Array.isArray(v.originOf) ? { originOf: texts(v.originOf, 200, 16) } : {}),
    ports: ports(v.ports),
    ...(Array.isArray(v.notes) ? { notes: texts(v.notes, 200, 10) } : {}),
  };
}

/**
 * Read a shared map. Everything is checked and cleaned again here: a file from someone else is
 * scan text like any other.
 */
export function readShare(
  text: string,
): { ok: true; bundle: ShareBundle } | { ok: false; error: string } {
  if (text.length > SHARE_MAX_CHARS)
    return { ok: false, error: "That shared map is too big to open." };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, error: "That shared map is damaged (it isn't JSON)." };
  }
  if (!isRecord(v) || v.kind !== SHARE_KIND)
    return { ok: false, error: "That file is not a shared Lattice map." };
  if (typeof v.version !== "number" || v.version > SHARE_VERSION) {
    return {
      ok: false,
      error: "That map was shared from a newer Lattice. Update Lattice, then open it.",
    };
  }
  const g = isRecord(v.graph) ? v.graph : {};
  const nodes = (Array.isArray(g.nodes) ? g.nodes : [])
    .map(readNode)
    .filter((n): n is GraphNode => n !== null);
  const ids = new Set(nodes.map((n) => n.id));
  const links = (Array.isArray(g.links) ? g.links : [])
    .filter(
      (l): l is GraphLink =>
        isRecord(l) &&
        isString(l.source) &&
        isString(l.target) &&
        ids.has(l.source) &&
        ids.has(l.target),
    )
    .map((l) => ({ source: l.source, target: l.target, label: clean(l.label, 80) }));
  const geo = (Array.isArray(v.geo) ? v.geo : [])
    .map(readGeo)
    .filter((x): x is GeoHost => x !== null);
  const hosts = Array.isArray(g.hosts)
    ? g.hosts.map(readHostRow).filter((r): r is HostRow => r !== null)
    : undefined;
  if (!nodes.length && !geo.length && !hosts?.length)
    return { ok: false, error: "That shared map has nothing on it." };
  const title = clean(v.title, 200) || "Shared map";
  return {
    ok: true,
    bundle: {
      kind: SHARE_KIND,
      version: SHARE_VERSION,
      app: clean(v.app, 40),
      at: typeof v.at === "number" && Number.isFinite(v.at) ? v.at : 0,
      title,
      graph: { title, kicker: "Shared from Lattice", nodes, links, ...(hosts ? { hosts } : {}) },
      geo,
      labels: ownDict(v.labels, (x): x is string => isString(x) && x.length <= 200),
      scope: ownDict(v.scope, (x): x is "in" | "out" => x === "in" || x === "out"),
      rules: isString(v.rules) ? v.rules.slice(0, 100_000) : "",
      notes: ownDict(v.notes, isNote),
    },
  };
}

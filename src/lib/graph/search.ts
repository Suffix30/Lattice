import { own } from "@/lib/dict";
import { portOf, severityOf, type HostRow } from "@/lib/graph/hosttable";
import { nameFor, type Labels } from "@/lib/graph/labels";
import { noteFor, type Notes } from "@/lib/graph/notes";
import type { GraphData, GraphNode } from "@/lib/graph/types";

/**
 * What a search can look at besides the nodes themselves: the host table (ports and software
 * per host), statuses and notes, and each address's scope.
 */
export type SearchContext = {
  rows?: Map<string, HostRow>;
  notes?: Notes;
  /** In or out of scope, by address (hand marks and rules together). */
  scope?: Record<string, "in" | "out">;
  /** The software seen on each host, by host node id (see softwareByHost). */
  software?: Map<string, string[]>;
  /** The map's links, for `near:` (a node and what is linked to it). */
  links?: { source: string; target: string }[];
  /** Filled in by searchNodes: the ids each `near:` value stands for. */
  near?: Map<string, Set<string>>;
};

/** One word of a query: `-` excludes, `field:value` looks at one thing, the rest is text. */
export type Term = { not: boolean; field: string | null; value: string };

/** The fields a search understands, and the other names they go by. */
const FIELDS: Record<string, string> = {
  port: "port",
  ports: "port",
  service: "service",
  svc: "service",
  tech: "service",
  software: "service",
  kind: "kind",
  type: "kind",
  sev: "severity",
  severity: "severity",
  status: "status",
  scope: "scope",
  name: "name",
  host: "name",
  title: "title",
  tag: "tag",
  note: "note",
  near: "near",
};

/** Split a query into terms. `field:"two words"` keeps the words together. */
export function parseQuery(query: string): Term[] {
  const out: Term[] = [];
  for (const m of query.matchAll(/(-?)(?:([a-z]+):)?("([^"]*)"?|\S+)/gi)) {
    const not = m[1] === "-";
    const field = m[2] ? (own(FIELDS, m[2].toLowerCase()) ?? null) : null;
    const raw = m[4] ?? m[3];
    // An unknown field is plain text, colon and all (`http://`, `a:b`).
    const value = (m[2] && !field ? `${m[2]}:${raw}` : raw).toLowerCase();
    if (!value && !field) continue;
    out.push({ not, field, value });
  }
  return out;
}

function haystack(n: GraphNode, labels?: Labels, ctx?: SearchContext): string {
  return [
    nameFor(labels, n.id) ?? "",
    n.label,
    n.kind,
    n.zone,
    n.role,
    n.summary,
    n.tags.join(" "),
    n.facts.map((f) => `${f.k} ${f.v}`).join(" "),
    ctx?.notes ? (noteFor(ctx.notes, n.id)?.note ?? "") : "",
  ]
    .join(" ")
    .toLowerCase();
}

const has = (list: string[], value: string) => list.some((s) => s.toLowerCase().includes(value));

function fieldMatch(
  n: GraphNode,
  t: Term,
  labels: Labels | undefined,
  ctx: SearchContext | undefined,
): boolean {
  const row = ctx?.rows?.get(n.id);
  const v = t.value;
  switch (t.field) {
    case "port": {
      const wanted = v
        .split(",")
        .map(Number)
        .filter((p) => p > 0);
      if (n.kind === "port") return wanted.includes(portOf(n.label) ?? -1);
      return Boolean(row && row.ports.some((p) => wanted.includes(p)));
    }
    case "service":
      if (n.kind === "tech") return n.label.toLowerCase().includes(v);
      if (n.kind === "port")
        return has(Object.values(n.services ?? {}), v) || n.role.toLowerCase().includes(v);
      return has(Object.values(row?.services ?? {}), v) || has(ctx?.software?.get(n.id) ?? [], v);
    case "kind":
      return n.kind.startsWith(v);
    case "severity": {
      const sev = v.toUpperCase();
      if (n.kind === "finding") return severityOf(n).startsWith(sev);
      return Boolean(row && row.findings.some((f) => f.severity.startsWith(sev)));
    }
    case "status": {
      const s = ctx?.notes ? noteFor(ctx.notes, n.id)?.status : undefined;
      if (v === "none" || v === "") return !s;
      // `status:fp` and `status:false` both mean false positive.
      return Boolean(s && (s.startsWith(v) || (v === "fp" && s === "false-positive")));
    }
    case "scope": {
      if (!row) return false;
      const s = own(ctx?.scope ?? {}, row.address);
      return v === "unlisted" || v === "none" ? !s : Boolean(s && s.startsWith(v));
    }
    case "name":
      return [nameFor(labels, n.id) ?? "", n.label, ...(row?.names ?? [])].some((s) =>
        s.toLowerCase().includes(v),
      );
    case "title":
      return has(row?.titles ?? [], v) || has(n.kind === "web" ? n.facts.map((f) => f.v) : [], v);
    case "tag":
      return has(n.tags, v);
    case "near":
      return Boolean(ctx?.near?.get(v)?.has(n.id.toLowerCase()));
    case "note": {
      const note = ctx?.notes ? noteFor(ctx.notes, n.id)?.note : undefined;
      return Boolean(note && note.toLowerCase().includes(v));
    }
    default:
      return haystack(n, labels, ctx).includes(v);
  }
}

/** For each id: itself and the ids one link away from it. */
function nearSets(ids: string[], links: { source: string; target: string }[]) {
  const out = new Map(ids.map((id) => [id, new Set([id])]));
  for (const l of links) {
    out.get(l.source.toLowerCase())?.add(l.target.toLowerCase());
    out.get(l.target.toLowerCase())?.add(l.source.toLowerCase());
  }
  return out;
}

/**
 * Nodes matching every term of the query, or null when the query is empty. Plain words are
 * looked for anywhere in a node's text; `port:3389`, `service:ssh`, `kind:host`, `sev:high`,
 * `status:todo`, `scope:out`, `name:`, `title:`, `tag:`, `note:` and `near:` (a node's id and
 * what is linked to it) look at one thing, and `-` in front of a term leaves out what it matches.
 */
export function searchNodes(
  nodes: GraphNode[],
  query: string,
  labels?: Labels,
  ctx?: SearchContext,
): GraphNode[] | null {
  const terms = parseQuery(query.trim());
  if (!terms.length) return null;
  const nearIds = terms.filter((t) => t.field === "near").map((t) => t.value);
  if (nearIds.length) ctx = { ...ctx, near: nearSets(nearIds, ctx?.links ?? []) };
  return nodes.filter((n) => terms.every((t) => fieldMatch(n, t, labels, ctx) !== t.not));
}

export type Pivot = { key: string; count: number; query: string };

/** A product without its version: "OpenSSH 9.6p1" → "OpenSSH", "nginx/1.25" → "nginx". */
export function productOf(service: string): string {
  const words = service.trim().split(/[\s/]+/);
  const out: string[] = [];
  for (const w of words) {
    if (/^v?\d/.test(w) || /^\(/.test(w)) break;
    out.push(w);
  }
  return (out.join(" ") || service).slice(0, 60);
}

const quote = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, "")}"` : s);

/**
 * The hosts each piece of software is seen on, by its name: software hangs off a port or a web
 * page, and that off the host (or the host directly).
 */
export function techHosts(graph: Pick<GraphData, "nodes" | "links">): Map<string, Set<string>> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const l of graph.links) {
    (adj.get(l.source) ?? adj.set(l.source, []).get(l.source)!).push(l.target);
    (adj.get(l.target) ?? adj.set(l.target, []).get(l.target)!).push(l.source);
  }
  const out = new Map<string, Set<string>>();
  for (const n of graph.nodes) {
    if (n.kind !== "tech") continue;
    const hosts = out.get(n.label) ?? out.set(n.label, new Set()).get(n.label)!;
    for (const a of adj.get(n.id) ?? []) {
      const near = byId.get(a);
      if (!near) continue;
      if (near.kind === "host") hosts.add(a);
      else if (near.kind === "port" || near.kind === "web") {
        for (const b of adj.get(a) ?? []) if (byId.get(b)?.kind === "host") hosts.add(b);
      }
    }
  }
  for (const [k, v] of out) if (!v.size) out.delete(k);
  return out;
}

/** The software seen on each host, by host node id: techHosts turned round. */
export function softwareByHost(tech: Map<string, Set<string>>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [name, hosts] of tech)
    for (const h of hosts) (out.get(h) ?? out.set(h, []).get(h)!).push(name);
  return out;
}

/**
 * How many hosts have each open port, each service and each piece of software, so the one that
 * stands out can be found. `rare` puts the least common first; ties by name.
 */
export function pivots(
  rows: HostRow[],
  graph: Pick<GraphData, "nodes" | "links">,
  rare = true,
): { ports: Pivot[]; services: Pivot[]; tech: Pivot[] } {
  const ports = new Map<number, number>();
  const services = new Map<string, number>();
  const tech = techHosts(graph);
  for (const r of rows) {
    for (const p of r.ports) ports.set(p, (ports.get(p) ?? 0) + 1);
    const seen = new Set<string>();
    // Software found by nmap is named on the port as well: count it once, under software.
    for (const s of Object.values(r.services)) if (!tech.has(s)) seen.add(productOf(s));
    for (const s of seen) services.set(s, (services.get(s) ?? 0) + 1);
  }
  const order = (a: Pivot, b: Pivot) =>
    (rare ? a.count - b.count : b.count - a.count) ||
    a.key.localeCompare(b.key, undefined, { numeric: true });
  return {
    ports: [...ports]
      .map(([p, count]) => ({ key: String(p), count, query: `port:${p}` }))
      .sort(order),
    services: [...services]
      .map(([s, count]) => ({ key: s, count, query: `service:${quote(s.toLowerCase())}` }))
      .sort(order),
    tech: [...tech]
      .map(([s, hosts]) => ({ key: s, count: hosts.size, query: `tech:${quote(s.toLowerCase())}` }))
      .sort(order),
  };
}

/** What the map shows before anything has been imported or scanned. */
export const EMPTY_GRAPH = {
  title: "No map yet",
  kicker: "Import a scan or run one",
  nodes: [],
  links: [],
};

/**
 * One host table behind everything. Every host on the map as one row: its address, the
 * names that resolve to it (or the addresses a name resolves to), open ports, what runs on
 * them, web origins and findings. The snapshot for Changes, the report, Copy as, the world
 * map's placement and the table view all read these rows, so they can never disagree about
 * which port or finding belongs to which host.
 */
import { addressFromId } from "@/lib/graph/labels";
import { LOOKS, type LookKind } from "@/lib/graph/lookalike";
import type { GraphData, GraphNode } from "@/lib/graph/types";
import type { GeoHost } from "@/lib/geo/types";

export type HostFinding = {
  /** The finding's node id. */
  id: string;
  title: string;
  /** CRITICAL, HIGH, MEDIUM, LOW or INFO. */
  severity: string;
  detail: string;
  /** CVE ids the scanner named for it, when it named any. */
  cves?: string[];
  /** The web address and the port the scanner put it on, when it said. */
  url?: string;
  port?: string;
};

export type HostRow = {
  /** The host's node id (`ip:…` or `dns:…`). */
  id: string;
  /** The key names and scope marks are stored under: an IP address or a host name. */
  address: string;
  isIp: boolean;
  /** The node's own label, as drawn. */
  label: string;
  /** For an address, the names that resolve to it; for a name, the addresses it resolves to. */
  names: string[];
  ports: number[];
  /** What runs on some ports, e.g. 22 → "OpenSSH 9.6". */
  services: Record<number, string>;
  /** Protocol (tcp, udp) of the ports where the scan said which. */
  protocols?: Record<number, string>;
  /** Web origins reached from this host, e.g. https://www.example.com. */
  web: string[];
  /** What the web pages said about themselves: titles and the scanner's notes. */
  titles: string[];
  findings: HostFinding[];
  /** Fingerprints its sites and ports carry (see lookalike.ts), when the scan recorded any. */
  marks?: HostMarks;
};

export type HostMarks = Partial<Record<LookKind, string[]>>;
const LOOK_KINDS = Object.keys(LOOKS) as LookKind[];

const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export function portOf(label: string): number | null {
  const m = label.match(/^(\d{1,5})\//);
  const p = m ? Number(m[1]) : 0;
  return p > 0 && p < 65536 ? p : null;
}

function fact(node: GraphNode, key: string): string {
  return node.facts.find((f) => f.k === key)?.v ?? "";
}

/** The CVE ids a finding node lists in its "CVEs" fact, upper-cased, once each. */
function cvesOf(node: GraphNode): string[] | undefined {
  const ids = fact(node, "CVEs").match(/CVE-\d{4}-\d{4,}/gi);
  return ids ? [...new Set(ids.map((c) => c.toUpperCase()))] : undefined;
}

/** The web address and port a finding node names in its facts. */
function placeOf(node: GraphNode): { url?: string; port?: string } {
  const url = fact(node, "URL");
  const port = fact(node, "Port");
  return { ...(url ? { url } : {}), ...(port ? { port } : {}) };
}

/** A finding node's severity, as one of the five words. */
export function severityOf(node: GraphNode): string {
  const s = (fact(node, "Severity") || node.role || "").toUpperCase();
  return SEVERITIES.find((w) => s.startsWith(w)) ?? "INFO";
}

/** Most severe first. */
export function severityRank(severity: string): number {
  const i = SEVERITIES.indexOf(severity);
  return i < 0 ? SEVERITIES.length : i;
}

/**
 * The host table of a graph. A run too big to draw carries the table of everything it found
 * (`graph.hosts`), and that is what is read; otherwise the rows come from the drawn nodes.
 */
export function hostRows(graph: GraphData): HostRow[] {
  return graph.hosts ?? hostRowsFromNodes(graph);
}

/** How many hosts are in the table but have no node on the map. */
export function undrawnHosts(graph: GraphData): number {
  if (!graph.hosts) return 0;
  const drawn = new Set(graph.nodes.map((n) => n.id));
  let n = 0;
  for (const r of graph.hosts) if (!drawn.has(r.id)) n += 1;
  return n;
}

/** The host rows worked out from the drawn nodes and links alone. */
export function hostRowsFromNodes(graph: GraphData): HostRow[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  const link = (a: string, b: string) => (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
  const resolvesTo = new Map<string, string[]>();
  const resolvedBy = new Map<string, string[]>();
  for (const l of graph.links) {
    link(l.source, l.target);
    link(l.target, l.source);
    if (l.label === "resolves") {
      (resolvesTo.get(l.source) ?? resolvesTo.set(l.source, []).get(l.source)!).push(l.target);
      (resolvedBy.get(l.target) ?? resolvedBy.set(l.target, []).get(l.target)!).push(l.source);
    }
  }
  const addressOf = (id: string) => addressFromId(id) ?? "";

  const rows: HostRow[] = [];
  for (const n of graph.nodes) {
    if (n.kind !== "host") continue;
    const address = addressFromId(n.id);
    if (!address) continue;
    // Ports a big scan lists on the host itself instead of drawing as nodes.
    const ports = new Set<number>(n.ports ?? []);
    const services: Record<number, string> = { ...n.services };
    const protocols: Record<number, string> = {};
    const web = new Set<string>();
    const titles = new Set<string>();
    const findings = new Map<string, HostFinding>();
    const marks: HostMarks = {};
    const keepMarks = (node: GraphNode) => {
      for (const kind of LOOK_KINDS) {
        const v = fact(node, LOOKS[kind].fact);
        if (!v) continue;
        const list = (marks[kind] ??= []);
        if (!list.includes(v) && list.length < 8) list.push(v);
      }
    };
    keepMarks(n);
    const seen = new Set([n.id]);
    const queue = [n.id];
    while (queue.length) {
      const id = queue.shift()!;
      for (const next of adj.get(id) ?? []) {
        if (seen.has(next)) continue;
        const node = byId.get(next);
        if (!node) continue;
        // Stay in this host's territory: don't cross into another host.
        if (node.kind === "host" && next !== n.id) continue;
        // Software is shared: one node for every port running it, on any host. Walking
        // through it would hand this host the ports of others.
        if (node.kind === "tech") continue;
        // A web page can be shared too (two addresses, one name): a port reached through
        // one belongs to this host only if its id says so.
        if (node.kind === "port" && id !== n.id && !next.startsWith(`port:${address}:`)) continue;
        seen.add(next);
        if (node.kind === "port" || node.kind === "web") keepMarks(node);
        if (node.kind === "port") {
          const p = portOf(node.label);
          if (p) {
            ports.add(p);
            const proto = node.label.match(/^\d+\/(tcp|udp|sctp)\b/i)?.[1];
            if (proto) protocols[p] = proto.toLowerCase();
            if (node.services?.[p]) services[p] = node.services[p];
            for (const t of adj.get(next) ?? []) {
              const tech = byId.get(t);
              if (tech?.kind === "tech") services[p] = tech.label;
            }
          }
        } else if (node.kind === "web" && node.id.startsWith("web:")) {
          web.add(node.id.slice(4));
          for (const k of ["Title", "Context"]) {
            const v = fact(node, k);
            if (v) titles.add(v);
          }
        } else if (node.kind === "finding") {
          findings.set(node.id, {
            id: node.id,
            title: node.label,
            severity: severityOf(node),
            detail: node.summary,
            cves: cvesOf(node),
            ...placeOf(node),
          });
          // A finding ends a path: what hangs off it is not this host's.
          continue;
        }
        queue.push(next);
      }
    }
    const names = [...(resolvedBy.get(n.id) ?? []), ...(resolvesTo.get(n.id) ?? [])]
      .map(addressOf)
      .filter((a) => a && a !== address);
    rows.push({
      id: n.id,
      address,
      isIp: n.id.startsWith("ip:"),
      label: n.label,
      names: [...new Set(names)].sort(),
      ports: [...ports].sort((a, b) => a - b),
      services,
      protocols,
      web: [...web].sort(),
      titles: [...titles],
      findings: [...findings.values()].sort(
        (a, b) => severityRank(a.severity) - severityRank(b.severity),
      ),
      ...(Object.keys(marks).length ? { marks } : {}),
    });
  }
  return rows;
}

/**
 * Every finding on the map, with the host it belongs to (by the host table), most severe
 * first. Findings that are only in the host table (a run too big to draw) are included.
 */
export function findingRows(
  graph: GraphData,
  rows: HostRow[] = hostRows(graph),
): Array<HostFinding & { host: string; hostId: string | null }> {
  const owner = new Map<string, HostRow>();
  for (const r of rows) {
    // An address wins over a name for the same finding: it is the more exact owner.
    for (const f of r.findings) if (!owner.has(f.id) || r.isIp) owner.set(f.id, r);
  }
  const out: Array<HostFinding & { host: string; hostId: string | null }> = [];
  const seen = new Set<string>();
  for (const n of graph.nodes) {
    if (n.kind !== "finding") continue;
    seen.add(n.id);
    const r = owner.get(n.id);
    const hostFact = fact(n, "Host");
    out.push({
      id: n.id,
      title: n.label,
      severity: severityOf(n),
      detail: n.summary,
      cves: cvesOf(n),
      ...placeOf(n),
      host: hostFact || r?.address || "",
      hostId: r?.id ?? null,
    });
  }
  for (const [id, r] of owner) {
    if (seen.has(id)) continue;
    const f = r.findings.find((x) => x.id === id)!;
    out.push({ ...f, host: r.address, hostId: r.id });
  }
  return out.sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}

/**
 * Two host tables as one: a host in both has the union of what each found. What `base` says
 * about a service or a title wins.
 */
export function mergeHostRows(base: HostRow[], extra: HostRow[]): HostRow[] {
  const out = new Map<string, HostRow>();
  for (const r of base) out.set(r.id, r);
  for (const r of extra) {
    const cur = out.get(r.id);
    if (!cur) {
      out.set(r.id, r);
      continue;
    }
    const findings = new Map(cur.findings.map((f) => [f.id, f]));
    for (const f of r.findings) if (!findings.has(f.id)) findings.set(f.id, f);
    out.set(r.id, {
      ...cur,
      names: [...new Set([...cur.names, ...r.names])].sort(),
      ports: [...new Set([...cur.ports, ...r.ports])].sort((a, b) => a - b),
      services: { ...r.services, ...cur.services },
      ...(cur.protocols || r.protocols ? { protocols: { ...r.protocols, ...cur.protocols } } : {}),
      web: [...new Set([...cur.web, ...r.web])].sort(),
      titles: [...new Set([...cur.titles, ...r.titles])],
      findings: [...findings.values()].sort(
        (a, b) => severityRank(a.severity) - severityRank(b.severity),
      ),
      ...(cur.marks || r.marks ? { marks: joinMarks(cur.marks, r.marks) } : {}),
    });
  }
  return [...out.values()];
}

function joinMarks(a: HostMarks = {}, b: HostMarks = {}): HostMarks {
  const out: HostMarks = {};
  for (const kind of LOOK_KINDS) {
    const list = [...new Set([...(a[kind] ?? []), ...(b[kind] ?? [])])].slice(0, 8);
    if (list.length) out[kind] = list;
  }
  return out;
}

/** A host row with where it is, for hosts that are also on the world map. */
export type MapHost = HostRow & {
  /** "City, Country" when the host is placed on the map. */
  where: string;
  /** The map point's id, when there is one. */
  geoId?: string;
};

/**
 * The host table for everything loaded: the graph's hosts, plus hosts that are only on the
 * world map (a Shodan or Censys export, an IP list). Addresses you looked up by hand and your
 * own connection are not part of any scan and are left out.
 */
export function mapHosts(graph: GraphData, geo: GeoHost[], rows = hostRows(graph)): MapHost[] {
  const out = new Map<string, MapHost>();
  for (const r of rows) out.set(r.address, { ...r, where: "" });
  for (const h of geo) {
    if (h.lookup) continue;
    const where = [h.city, h.country].filter(Boolean).join(", ");
    const cur = out.get(h.ip);
    if (cur) {
      if (!cur.where) cur.where = where;
      cur.geoId ??= h.id;
      const ports = new Set([...cur.ports, ...h.ports]);
      cur.ports = [...ports].sort((a, b) => a - b);
    } else {
      out.set(h.ip, {
        id: h.id,
        geoId: h.id,
        address: h.ip,
        isIp: true,
        label: h.label && h.label !== h.ip ? h.label : h.ip,
        names: [],
        ports: [...h.ports].sort((a, b) => a - b),
        services: {},
        web: [],
        titles: [],
        findings: [],
        where,
      });
    }
  }
  return [...out.values()];
}

/** Whether a row's address is an IPv4 address. */
export function isIpv4(address: string): boolean {
  return IPV4.test(address);
}

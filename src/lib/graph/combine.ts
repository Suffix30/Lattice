/**
 * Layer one map onto another: a BBOT subdomain run and an nmap service scan of the same
 * target become one map. Every reader names hosts, ports and findings the same way
 * (`ip:…`, `dns:…`, `port:host:443/tcp`), so the same thing found twice is one node.
 */
import { hostRows, mergeHostRows } from "@/lib/graph/hosttable";
import { withLookAlikes } from "@/lib/graph/lookalike";
import type { GraphData, GraphNode } from "@/lib/graph/types";
import type { GeoHost } from "@/lib/geo/types";

function mergeNode(a: GraphNode, b: GraphNode): GraphNode {
  const facts = [...a.facts];
  const have = new Set(a.facts.map((f) => `${f.k}\u0000${f.v}`));
  for (const f of b.facts) {
    const key = `${f.k}\u0000${f.v}`;
    if (!have.has(key)) {
      have.add(key);
      facts.push(f);
    }
  }
  const ports =
    a.ports || b.ports
      ? [...new Set([...(a.ports ?? []), ...(b.ports ?? [])])].sort((x, y) => x - y)
      : undefined;
  const services = a.services || b.services ? { ...b.services, ...a.services } : undefined;
  return {
    ...a,
    summary: a.summary || b.summary,
    facts,
    tags: [...new Set([...a.tags, ...b.tags])],
    ...(ports ? { ports } : {}),
    ...(services ? { services } : {}),
  };
}

/**
 * `base` with `extra` layered on. What `base` already says about a node wins; `extra` adds
 * what it lacks. Returns how many nodes and links are new.
 */
export function combineGraphs(
  base: GraphData,
  extra: GraphData,
): { graph: GraphData; added: { nodes: number; links: number } } {
  const nodes = new Map(base.nodes.map((n) => [n.id, n]));
  let addedNodes = 0;
  for (const n of extra.nodes) {
    const cur = nodes.get(n.id);
    if (cur) nodes.set(n.id, mergeNode(cur, n));
    else {
      nodes.set(n.id, n);
      addedNodes += 1;
    }
  }
  const key = (l: { source: string; target: string; label: string }) =>
    `${l.source}\u0000${l.target}\u0000${l.label}`;
  const seen = new Set(base.links.map(key));
  const links = [...base.links];
  for (const l of extra.links) {
    const k = key(l);
    if (seen.has(k)) continue;
    seen.add(k);
    links.push(l);
  }
  const titles = [base.title, extra.title].filter(Boolean);
  // A run too big to draw keeps a table of every host beside its nodes: the layered map keeps
  // both tables, and a host drawn in one and only listed in the other becomes one row.
  const hosts =
    base.hosts || extra.hosts ? mergeHostRows(hostRows(base), hostRows(extra)) : undefined;
  // Two files can each hold one host of a pair that share a certificate: link them again.
  const joined = withLookAlikes({ ...base, nodes: [...nodes.values()], links });
  return {
    graph: {
      title:
        titles.length === 2 && titles[0] !== titles[1]
          ? `${titles[0]} + ${titles[1]}`
          : base.title || extra.title,
      kicker: base.kicker || extra.kicker,
      nodes: [...nodes.values()],
      links: joined.links,
      ...(hosts ? { hosts } : {}),
    },
    added: { nodes: addedNodes, links: joined.links.length - base.links.length },
  };
}

/** World-map points from both, one per address: what is already placed keeps its place. */
export function combineGeo(base: GeoHost[], extra: GeoHost[]): GeoHost[] {
  const out = new Map(base.map((h) => [h.ip, h]));
  for (const h of extra) {
    const cur = out.get(h.ip);
    if (!cur) {
      out.set(h.ip, h);
      continue;
    }
    const ports = [...new Set([...cur.ports, ...h.ports])].sort((x, y) => x - y);
    const notes =
      cur.notes || h.notes ? [...new Set([...(cur.notes ?? []), ...(h.notes ?? [])])] : undefined;
    // A point a scan found is no longer only a hand lookup.
    const lookup = cur.lookup && h.lookup ? true : undefined;
    out.set(h.ip, {
      ...cur,
      ports,
      ...(notes ? { notes } : {}),
      lookup,
      city: cur.city ?? h.city,
      region: cur.region ?? h.region,
      country: cur.country ?? h.country,
      org: cur.org ?? h.org,
      cdn: cur.cdn ?? h.cdn,
      ...(cur.originOf || h.originOf
        ? { originOf: [...new Set([...(cur.originOf ?? []), ...(h.originOf ?? [])])] }
        : {}),
    });
  }
  return [...out.values()];
}

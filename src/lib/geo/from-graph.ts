import type { GraphData } from "@/lib/graph/types";
import { isPrivate } from "@/lib/scan/target";
import { geolocate, jitter } from "@/lib/geo/geoip";
import type { GeoHost } from "@/lib/geo/types";

const IPV4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;

type HostLite = { ip: string; label: string; ports: Set<number> };

/** The public IPv4 a node is about, from its Address/Host fact or its label. */
function ipOf(facts: { k: string; v: string }[], label: string): string | null {
  for (const f of facts) {
    if ((f.k === "Address" || f.k === "Host") && IPV4.test(f.v)) return f.v.match(IPV4)![1];
  }
  return IPV4.test(label) ? label.match(IPV4)![1] : null;
}

/** Hosts in a graph that have a public IPv4, with the ports reachable from each. */
export function publicHosts(graph: GraphData): HostLite[] {
  const anchors = new Map<string, HostLite>(); // node id -> host
  const nodeIp = new Map<string, string>(); // node id -> its own ip (any, for stopping BFS)
  for (const n of graph.nodes) {
    const ip = ipOf(n.facts, n.label);
    if (!ip) continue;
    nodeIp.set(n.id, ip);
    if (!isPrivate(ip)) {
      const existing = anchors.get(n.id);
      const label = IPV4.test(n.label) ? ip : n.label;
      if (existing) existing.label = label;
      else anchors.set(n.id, { ip, label, ports: new Set() });
    }
  }
  if (!anchors.size) return [];

  // Adjacency, so we can collect the ports hanging off each host.
  const adj = new Map<string, string[]>();
  for (const l of graph.links) {
    (adj.get(l.source) ?? adj.set(l.source, []).get(l.source)!).push(l.target);
    (adj.get(l.target) ?? adj.set(l.target, []).get(l.target)!).push(l.source);
  }
  const portOf = (label: string) => {
    const m = label.match(/^(\d{1,5})\//);
    return m ? Number(m[1]) : null;
  };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  for (const [anchorId, host] of anchors) {
    const seen = new Set([anchorId]);
    const queue = [anchorId];
    while (queue.length) {
      const id = queue.shift()!;
      for (const next of adj.get(id) ?? []) {
        if (seen.has(next)) continue;
        // Don't wander into another host's territory.
        if (next !== anchorId && nodeIp.has(next) && nodeIp.get(next) !== host.ip) continue;
        seen.add(next);
        const node = byId.get(next);
        if (node?.kind === "port") {
          const p = portOf(node.label);
          if (p) host.ports.add(p);
        }
        queue.push(next);
      }
    }
  }
  // One node's IP can appear on several nodes (host, its URL, …). Merge to one host per IP.
  const byIp = new Map<string, HostLite>();
  for (const h of anchors.values()) {
    const cur = byIp.get(h.ip);
    if (!cur) {
      byIp.set(h.ip, h);
      continue;
    }
    for (const p of h.ports) cur.ports.add(p);
    if (cur.label === cur.ip && h.label !== h.ip) cur.label = h.label;
  }
  return [...byIp.values()];
}

export type GeoResult = {
  hosts: GeoHost[];
  /** How many public hosts had no known location (reserved ranges, gaps). */
  unplaceable: number;
};

/** Turn a scan's graph into located hosts for the globe/map. */
export async function geolocateGraph(graph: GraphData): Promise<GeoResult> {
  const hosts = publicHosts(graph);
  const out: GeoHost[] = [];
  let unplaceable = 0;
  await Promise.all(
    hosts.map(async (h) => {
      const loc = await geolocate(h.ip);
      if (!loc) {
        unplaceable += 1;
        return;
      }
      out.push({
        id: `geo:${h.ip}`,
        ip: h.ip,
        lat: jitter(h.ip, loc.lat),
        lon: jitter(`${h.ip}x`, loc.lon),
        label: h.label,
        country: loc.cc,
        ports: [...h.ports].sort((a, b) => a - b),
      });
    }),
  );
  return { hosts: out, unplaceable };
}

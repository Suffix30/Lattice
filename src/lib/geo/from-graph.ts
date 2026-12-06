import { hostRows } from "@/lib/graph/hosttable";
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

/** The addresses a name resolved to, from its Addresses fact (see bbot.ts). */
function resolvedOf(facts: { k: string; v: string }[]): string[] {
  const v = facts.find((f) => f.k === "Addresses")?.v;
  return v ? v.split(/,\s*/).filter(Boolean) : [];
}

/**
 * Hosts in a graph that have a public address, with their open ports, from the host table (see
 * hosttable.ts). An address also gets the ports of the names that resolve to it, and a name
 * that only says which addresses it has (in its facts) is placed at those addresses.
 */
export function publicHosts(graph: GraphData): HostLite[] {
  const rows = hostRows(graph);
  const byAddress = new Map(rows.map((r) => [r.address, r]));
  const byIp = new Map<string, HostLite>();
  const add = (ip: string, label: string, ports: number[]) => {
    if (isPrivate(ip)) return;
    const cur = byIp.get(ip) ?? byIp.set(ip, { ip, label: ip, ports: new Set() }).get(ip)!;
    for (const p of ports) cur.ports.add(p);
    if (cur.label === cur.ip && label && label !== ip) cur.label = label;
  };
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const r of rows) {
    if (r.isIp && IPV4.test(r.address)) {
      add(r.address, r.label, r.ports);
      for (const name of r.names) {
        const named = byAddress.get(name);
        if (named) add(r.address, named.label, named.ports);
      }
    } else {
      const node = nodeById.get(r.id);
      const ip = node ? ipOf(node.facts, "") : null;
      if (ip) add(ip, r.label, r.ports);
      // The addresses BBOT resolved the name to, when it sent no event for them.
      for (const a of node ? resolvedOf(node.facts) : []) add(a, r.label, r.ports);
    }
  }
  // Anything else that names a public address (a web page on a bare address, say) still puts
  // that address on the map.
  for (const n of graph.nodes) {
    if (n.kind === "host" || n.kind === "finding") continue;
    const ip = ipOf(n.facts, n.label);
    if (ip && !byIp.has(ip)) add(ip, ip, []);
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

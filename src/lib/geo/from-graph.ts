import { hostRows } from "@/lib/graph/hosttable";
import type { GraphData } from "@/lib/graph/types";
import { isPrivate } from "@/lib/scan/target";
import { cdnOf } from "@/lib/geo/cdn";
import { placeAll, type FinePlacer } from "@/lib/geo/place";
import type { GeoHost } from "@/lib/geo/types";

const IPV4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;

type HostLite = {
  ip: string;
  label: string;
  ports: Set<number>;
  /** BBOT's tags on the address and the names on it, for telling a CDN's address (see cdn.ts). */
  tags: Set<string>;
  cdn?: string;
};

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
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const add = (ip: string, label: string, ports: number[], tags?: string[]) => {
    if (isPrivate(ip)) return;
    const cur =
      byIp.get(ip) ?? byIp.set(ip, { ip, label: ip, ports: new Set(), tags: new Set() }).get(ip)!;
    for (const p of ports) cur.ports.add(p);
    for (const t of tags ?? []) cur.tags.add(t);
    if (cur.label === cur.ip && label && label !== ip) cur.label = label;
  };
  const tagsOf = (id: string) => nodeById.get(id)?.tags;
  for (const r of rows) {
    if (r.isIp) {
      add(r.address, r.label, r.ports, tagsOf(r.id));
      for (const name of r.names) {
        const named = byAddress.get(name);
        if (named) add(r.address, named.label, named.ports, tagsOf(named.id));
      }
    } else {
      const node = nodeById.get(r.id);
      const ip = node ? ipOf(node.facts, "") : null;
      if (ip) add(ip, r.label, r.ports, node?.tags);
      // The addresses BBOT resolved the name to, when it sent no event for them.
      for (const a of node ? resolvedOf(node.facts) : []) add(a, r.label, r.ports, node?.tags);
    }
  }
  // Anything else that names a public address (a web page on a bare address, say) still puts
  // that address on the map.
  for (const n of graph.nodes) {
    if (n.kind === "host" || n.kind === "finding") continue;
    const ip = ipOf(n.facts, n.label);
    if (ip && !byIp.has(ip)) add(ip, ip, []);
  }
  const out = [...byIp.values()];
  for (const h of out) h.cdn = cdnOf(h.ip, { tags: [...h.tags], ports: h.ports }) ?? undefined;
  return out;
}

export type GeoResult = {
  hosts: GeoHost[];
  /** How many public hosts had no known location (reserved ranges, gaps). */
  unplaceable: number;
};

/**
 * Turn a scan's graph into located hosts for the globe/map: to the city where `fine` (the
 * server's city database and online lookups) places them, to the country otherwise.
 */
export async function geolocateGraph(graph: GraphData, fine?: FinePlacer): Promise<GeoResult> {
  const hosts = publicHosts(graph);
  const places = await placeAll(
    hosts.map((h) => h.ip),
    fine,
  );
  const out: GeoHost[] = [];
  let unplaceable = 0;
  for (const h of hosts) {
    const p = places.get(h.ip);
    if (!p) {
      unplaceable += 1;
      continue;
    }
    const cdn = h.cdn ?? cdnOf(h.ip, { ports: h.ports, org: p.org }) ?? undefined;
    out.push({
      id: `geo:${h.ip}`,
      ip: h.ip,
      lat: p.lat,
      lon: p.lon,
      label: h.label,
      ...(p.city ? { city: p.city } : {}),
      ...(p.region ? { region: p.region } : {}),
      country: p.cc,
      ...(p.org ? { org: p.org } : {}),
      precision: p.source === "country" ? "country" : "city",
      ...(cdn ? { cdn } : {}),
      ports: [...h.ports].sort((a, b) => a - b),
    });
  }
  return { hosts: out, unplaceable };
}

import { describe, expect, it } from "vitest";
import { combineGeo, combineGraphs } from "@/lib/graph/combine";
import { hostRows } from "@/lib/graph/hosttable";
import { parseScan } from "@/lib/graph/import";
import type { GeoHost } from "@/lib/geo/types";

const bbot = [
  { type: "SCAN", id: "SCAN:1", data: { name: "s", target: { seeds: ["example.com"] } } },
  { type: "DNS_NAME", id: "D1", data: "www.example.com", resolved_hosts: ["192.0.2.10"] },
  { type: "IP_ADDRESS", id: "I1", data: "192.0.2.10", parent: "D1" },
]
  .map((e) => JSON.stringify(e))
  .join("\n");

const nmap = `<?xml version="1.0"?>
<nmaprun scanner="nmap" args="nmap -sV 192.0.2.10" start="1">
<host><status state="up"/><address addr="192.0.2.10" addrtype="ipv4"/>
<ports><port protocol="tcp" portid="443"><state state="open"/><service name="https" product="nginx"/></port></ports>
</host>
<runstats><finished time="2"/></runstats>
</nmaprun>`;

function graphOf(text: string) {
  const r = parseScan(text);
  if (!r.ok) throw new Error(r.error);
  return r.graph;
}

describe("adding a file to the map", () => {
  it("joins a name scan and a port scan of the same address into one host", () => {
    const a = graphOf(bbot);
    const b = graphOf(nmap);
    const { graph, added } = combineGraphs(a, b);
    const ip = hostRows(graph).find((r) => r.address === "192.0.2.10");
    expect(ip?.ports).toEqual([443]);
    expect(ip?.names).toContain("www.example.com");
    expect(graph.nodes.filter((n) => n.id === "ip:192.0.2.10")).toHaveLength(1);
    expect(added.nodes).toBeGreaterThan(0);
  });

  it("adds nothing when the same file is added twice", () => {
    const a = graphOf(nmap);
    const { graph, added } = combineGraphs(a, graphOf(nmap));
    expect(added).toEqual({ nodes: 0, links: 0 });
    expect(graph.nodes).toHaveLength(a.nodes.length);
  });

  it("keeps one map point per address and joins their ports", () => {
    const p = (ip: string, ports: number[], extra: Partial<GeoHost> = {}): GeoHost => ({
      id: `geo:${ip}`,
      ip,
      lat: 1,
      lon: 2,
      label: ip,
      ports,
      ...extra,
    });
    const out = combineGeo(
      [p("198.51.100.1", [22], { lookup: true })],
      [p("198.51.100.1", [443]), p("198.51.100.2", [80])],
    );
    expect(out.map((h) => [h.ip, h.ports, h.lookup])).toEqual([
      ["198.51.100.1", [22, 443], undefined],
      ["198.51.100.2", [80], undefined],
    ]);
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import { findingRows, hostRows, mapHosts } from "@/lib/graph/hosttable";
import { parseNmap } from "@/lib/graph/nmap";
import { publicHosts } from "@/lib/geo/from-graph";
import type { GeoHost } from "@/lib/geo/types";
import { dns, finding, ip, port, run, tech } from "@/test/bbot-fixtures";

const nmap = () => {
  const r = parseNmap(
    readFileSync(new URL("./fixtures/nmap-scripts.xml", import.meta.url), "utf8"),
  );
  if (!r.ok) throw new Error("expected ok");
  return r.graph;
};

const bbot = () => {
  const r = parseBbot(
    run([
      dns("www.example.com", { resolved: ["203.0.113.5"] }),
      ip("203.0.113.5"),
      port("www.example.com", 443),
      port("203.0.113.5", 22),
      tech("www.example.com", "nginx"),
      finding("www.example.com", "Weak thing", { vuln: true, severity: "HIGH" }),
    ]),
  );
  if (!r.ok) throw new Error("expected ok");
  return r.graph;
};

describe("the host table", () => {
  it("gives each nmap host its ports, services and findings", () => {
    const [row] = hostRows(nmap());
    expect(row.address).toBe("192.0.2.10");
    expect(row.isIp).toBe(true);
    expect(row.ports).toEqual([22, 80]);
    expect(row.services[80]).toContain("nginx");
    expect(row.findings.map((f) => f.title).sort()).toEqual([
      "http-vuln-cve2017-1001000",
      "smb-vuln-example",
    ]);
    expect(row.findings.every((f) => f.severity === "HIGH")).toBe(true);
  });

  it("links names and addresses both ways, and keeps each one's own ports", () => {
    const rows = hostRows(bbot());
    const name = rows.find((r) => r.address === "www.example.com")!;
    const addr = rows.find((r) => r.address === "203.0.113.5")!;
    expect(name.names).toEqual(["203.0.113.5"]);
    expect(addr.names).toEqual(["www.example.com"]);
    expect(name.ports).toEqual([443]);
    expect(addr.ports).toEqual([22]);
    expect(name.findings.map((f) => f.severity)).toEqual(["HIGH"]);
  });

  it("gives every finding one owner", () => {
    const g = bbot();
    const all = findingRows(g);
    expect(all).toHaveLength(1);
    expect(all[0].hostId).toBe(hostRows(g).find((r) => r.address === "www.example.com")!.id);
  });

  it("adds hosts that are only on the world map, but not lookups", () => {
    const geo: GeoHost[] = [
      {
        id: "geo:192.0.2.10",
        ip: "192.0.2.10",
        lat: 0,
        lon: 0,
        label: "x",
        city: "Town",
        country: "NL",
        ports: [443],
      },
      {
        id: "geo:198.51.100.3",
        ip: "198.51.100.3",
        lat: 0,
        lon: 0,
        label: "198.51.100.3",
        ports: [21],
      },
      {
        id: "geo:me",
        ip: "198.51.100.200",
        lat: 0,
        lon: 0,
        label: "Your connection",
        ports: [],
        lookup: true,
      },
    ];
    const rows = mapHosts(nmap(), geo);
    expect(rows.map((r) => r.address).sort()).toEqual(["192.0.2.10", "198.51.100.3"]);
    const merged = rows.find((r) => r.address === "192.0.2.10")!;
    expect(merged.ports).toEqual([22, 80, 443]);
    expect(merged.where).toBe("Town, NL");
  });

  it("places an address on the map with the ports of the names that resolve to it", () => {
    expect(publicHosts(bbot())).toEqual([
      { ip: "203.0.113.5", label: "www.example.com", ports: new Set([22, 443]), tags: new Set() },
    ]);
  });

  it("places a name at the addresses it resolved to when BBOT sent no event for them", () => {
    const r = parseBbot(
      run([
        dns("api.example.com", { resolved: ["198.51.100.7", "2001:db8::7", "not-an-ip"] }),
        dns("api.example.com", { resolved: ["198.51.100.8"] }),
        dns("intra.example.com", { resolved: ["10.0.0.5"] }),
        port("api.example.com", 443),
      ]),
    );
    if (!r.ok) throw new Error("expected ok");
    const api = r.graph.nodes.find((n) => n.id === "dns:api.example.com");
    expect(api?.facts).toContainEqual({
      k: "Addresses",
      v: "198.51.100.7, 2001:db8::7, 198.51.100.8",
    });
    const placed = publicHosts(r.graph);
    expect(placed.map((h) => h.ip)).toEqual(["198.51.100.7", "2001:db8::7", "198.51.100.8"]);
    expect(placed[0]).toMatchObject({ label: "api.example.com", ports: new Set([443]) });
  });
});

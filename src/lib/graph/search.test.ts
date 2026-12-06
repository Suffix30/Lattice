import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import { hostRows } from "@/lib/graph/hosttable";
import { parseNmap } from "@/lib/graph/nmap";
import { withNote } from "@/lib/graph/notes";
import {
  parseQuery,
  pivots,
  productOf,
  searchNodes,
  softwareByHost,
  techHosts,
  type SearchContext,
} from "@/lib/graph/search";
import type { GraphData } from "@/lib/graph/types";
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
      ip("203.0.113.6"),
      port("www.example.com", 443),
      port("203.0.113.5", 22),
      port("203.0.113.6", 3389),
      port("203.0.113.6", 22),
      tech("www.example.com", "nginx"),
      finding("www.example.com", "Weak thing", { vuln: true, severity: "HIGH" }),
    ]),
  );
  if (!r.ok) throw new Error("expected ok");
  return r.graph;
};

const ctxOf = (g: GraphData, extra: Partial<SearchContext> = {}): SearchContext => ({
  rows: new Map(hostRows(g).map((r) => [r.id, r])),
  software: softwareByHost(techHosts(g)),
  ...extra,
});

const ids = (nodes: { id: string }[] | null) => (nodes ?? []).map((n) => n.id).sort();

describe("reading a query", () => {
  it("splits fields, quotes and leaving out", () => {
    expect(parseQuery('port:3389 -status:tested service:"apache httpd" ssh')).toEqual([
      { not: false, field: "port", value: "3389" },
      { not: true, field: "status", value: "tested" },
      { not: false, field: "service", value: "apache httpd" },
      { not: false, field: null, value: "ssh" },
    ]);
  });

  it("takes other names for a field, and keeps an unknown one as text", () => {
    expect(parseQuery("tech:nginx sev:HIGH")).toEqual([
      { not: false, field: "service", value: "nginx" },
      { not: false, field: "severity", value: "high" },
    ]);
    expect(parseQuery("https://www.example.com")).toEqual([
      { not: false, field: null, value: "https://www.example.com" },
    ]);
  });

  it("has nothing to look for in an empty query", () => {
    expect(parseQuery("   ")).toEqual([]);
    expect(searchNodes(bbot().nodes, "  ")).toBeNull();
  });
});

describe("searching by field", () => {
  it("port: means the port, not any text with those digits", () => {
    const g = bbot();
    const hits = searchNodes(g.nodes, "port:3389 kind:host", undefined, ctxOf(g));
    expect(ids(hits)).toEqual(["ip:203.0.113.6"]);
    // Plain text 22 would also find a port, but the field finds only the hosts with it.
    const both = searchNodes(g.nodes, "port:22 kind:host", undefined, ctxOf(g));
    expect(ids(both)).toEqual(["ip:203.0.113.5", "ip:203.0.113.6"]);
    // A list of ports matches any of them.
    expect(ids(searchNodes(g.nodes, "port:443,3389 kind:host", undefined, ctxOf(g)))).toEqual([
      "dns:www.example.com",
      "ip:203.0.113.6",
    ]);
  });

  it("port: on a port node checks its number", () => {
    const g = bbot();
    const hits = searchNodes(g.nodes, "port:3389 kind:port", undefined, ctxOf(g));
    expect(hits?.length).toBe(1);
    expect(hits?.[0].label).toMatch(/^3389\//);
  });

  it("service: finds hosts by what nmap saw on their ports", () => {
    const g = nmap();
    const hits = searchNodes(g.nodes, "service:nginx kind:host", undefined, ctxOf(g));
    expect(ids(hits)).toEqual(["ip:192.0.2.10"]);
    expect(searchNodes(g.nodes, "service:iis kind:host", undefined, ctxOf(g))).toEqual([]);
  });

  it("tech: finds the host a piece of software was seen on", () => {
    const g = bbot();
    const hits = searchNodes(g.nodes, "tech:nginx kind:host", undefined, ctxOf(g));
    expect(ids(hits)).toEqual(["dns:www.example.com"]);
  });

  it("sev: finds findings and the hosts that have them", () => {
    const g = bbot();
    const hits = searchNodes(g.nodes, "sev:high", undefined, ctxOf(g));
    expect(hits?.some((n) => n.kind === "finding")).toBe(true);
    expect(hits?.some((n) => n.id === "dns:www.example.com")).toBe(true);
    expect(hits?.some((n) => n.id === "ip:203.0.113.6")).toBe(false);
  });

  it("status:, note: and plain text read the notes", () => {
    const g = bbot();
    let notes = withNote({}, "203.0.113.6", { status: "interesting", note: "RDP open to all" });
    notes = withNote(notes, "203.0.113.5", { status: "false-positive" });
    const ctx = ctxOf(g, { notes });
    expect(ids(searchNodes(g.nodes, "status:interesting", undefined, ctx))).toEqual([
      "ip:203.0.113.6",
    ]);
    expect(ids(searchNodes(g.nodes, "status:fp", undefined, ctx))).toEqual(["ip:203.0.113.5"]);
    expect(ids(searchNodes(g.nodes, 'note:"rdp open"', undefined, ctx))).toEqual([
      "ip:203.0.113.6",
    ]);
    expect(ids(searchNodes(g.nodes, "rdp open", undefined, ctx))).toContain("ip:203.0.113.6");
    const none = searchNodes(g.nodes, "kind:host status:none", undefined, ctx);
    expect(ids(none)).toEqual(["dns:www.example.com"]);
  });

  it("scope: reads in, out and unlisted", () => {
    const g = bbot();
    const ctx = ctxOf(g, { scope: { "203.0.113.5": "in", "203.0.113.6": "out" } });
    expect(ids(searchNodes(g.nodes, "scope:out", undefined, ctx))).toEqual(["ip:203.0.113.6"]);
    expect(ids(searchNodes(g.nodes, "scope:unlisted", undefined, ctx))).toEqual([
      "dns:www.example.com",
    ]);
  });

  it("name: finds a host by a name that resolves to it, or by a name given in Lattice", () => {
    const g = bbot();
    const ctx = ctxOf(g);
    expect(ids(searchNodes(g.nodes, "name:www kind:host", undefined, ctx))).toEqual([
      "dns:www.example.com",
      "ip:203.0.113.5",
    ]);
    const labels = { "203.0.113.6": "Jump box" };
    expect(ids(searchNodes(g.nodes, 'name:"jump box"', labels, ctx))).toEqual(["ip:203.0.113.6"]);
  });

  it("a leading - leaves out what a term matches", () => {
    const g = bbot();
    const hits = searchNodes(g.nodes, "kind:host -port:22", undefined, ctxOf(g));
    expect(ids(hits)).toEqual(["dns:www.example.com"]);
  });

  it("an odd field value matches nothing instead of breaking", () => {
    const g = bbot();
    expect(searchNodes(g.nodes, "port:abc", undefined, ctxOf(g))).toEqual([]);
    // Not a field, so plain text: and no node says "constructor:qq".
    expect(parseQuery("constructor:qq")).toEqual([
      { not: false, field: null, value: "constructor:qq" },
    ]);
    expect(searchNodes(g.nodes, "constructor:qq", undefined, ctxOf(g))).toEqual([]);
    expect(searchNodes(g.nodes, "scope:in")).toEqual([]);
  });
});

describe("counts by port and software", () => {
  it("drops the version from a product", () => {
    expect(productOf("OpenSSH 9.6p1 Ubuntu")).toBe("OpenSSH");
    expect(productOf("nginx/1.25.3")).toBe("nginx");
    expect(productOf("Apache httpd 2.4.58 (Debian)")).toBe("Apache httpd");
    expect(productOf("9.6")).toBe("9.6");
  });

  it("counts hosts per port, rarest first, with a search for each", () => {
    const g = bbot();
    const { ports } = pivots(hostRows(g), g);
    expect(ports.map((p) => [p.key, p.count])).toEqual([
      ["443", 1],
      ["3389", 1],
      ["22", 2],
    ]);
    expect(ports[1].query).toBe("port:3389");
    const common = pivots(hostRows(g), g, false).ports;
    expect(common[0]).toMatchObject({ key: "22", count: 2 });
  });

  it("counts software by the hosts it is seen on", () => {
    const g = bbot();
    const { tech } = pivots(hostRows(g), g);
    expect(tech).toEqual([{ key: "nginx", count: 1, query: "tech:nginx" }]);
  });

  it("counts services by product, and quotes a name with spaces", () => {
    const g = nmap();
    const { services, tech } = pivots(hostRows(g), g);
    // nmap's software is counted under software, not twice.
    const all = [...services, ...tech].map((p) => p.key.toLowerCase());
    expect(all.filter((k) => k.includes("nginx")).length).toBe(1);
    for (const p of [...services, ...tech]) {
      if (p.key.includes(" ")) expect(p.query).toMatch(/:"[^"]+"$/);
    }
  });
});

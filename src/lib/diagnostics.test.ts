import { describe, expect, it } from "vitest";
import pkg from "../../package.json";
import { parseBbot } from "@/lib/graph/bbot";
import { diagnostics, unknownTypes, VERSION } from "@/lib/diagnostics";
import { dns, ip, port, run } from "@/test/bbot-fixtures";

const odd = (type: string, data: string) => ({
  type,
  id: `${type}:${data}`,
  data,
  host: "www.example.com",
  scope_distance: 0,
  module: "fixture",
  tags: [],
});

const parsed = () => {
  const r = parseBbot(
    run([
      dns("www.example.com"),
      ip("192.0.2.10"),
      port("192.0.2.10", 22),
      odd("ORG_STUB", "example-org"),
      odd("ORG_STUB", "example-other"),
      odd("SOCIAL", "example-social"),
      odd("secret.example.com", "x"),
    ]),
  );
  if (!r.ok) throw new Error("expected ok");
  return r;
};

describe("the version", () => {
  it("is package.json's", () => {
    expect(VERSION).toBe(pkg.version);
  });
});

describe("unknown BBOT event types", () => {
  it("are counted, and the import says so", () => {
    const r = parsed();
    expect(unknownTypes(r.graph)).toEqual([
      ["ORG_STUB", 2],
      ["(other)", 1],
      ["SOCIAL", 1],
    ]);
    expect(r.note).toMatch(/4 events of a type Lattice doesn't know, drawn as hosts/);
  });

  it("a scan of known types says nothing about them", () => {
    const r = parseBbot(run([ip("192.0.2.10"), port("192.0.2.10", 22)]));
    if (!r.ok) throw new Error("expected ok");
    expect(unknownTypes(r.graph)).toEqual([]);
    expect(r.note).not.toMatch(/doesn't know/);
  });
});

describe("the diagnostics block", () => {
  it("holds counts and no target data", () => {
    const r = parsed();
    const text = diagnostics({
      graph: r.graph,
      view: "graph",
      placed: 3,
      live: "following",
      pending: 2,
      userAgent: "TestBrowser/1.0\u0007",
    });
    expect(text).toContain(`Lattice ${pkg.version}`);
    expect(text).toMatch(/Map: \d+ nodes, \d+ links \(host \d+/);
    expect(text).toContain("World map: 3 placed");
    expect(text).toContain("Live feed: following");
    expect(text).toContain("Waiting for review: 2");
    expect(text).toContain("Unknown BBOT event types: ORG_STUB 2, (other) 1, SOCIAL 1");
    expect(text).toContain("Browser: TestBrowser/1.0");
    for (const secret of ["example.com", "192.0.2", "example-org", "secret"]) {
      expect(text).not.toContain(secret);
    }
    expect([...text].filter((c) => c < " " && c !== "\n")).toEqual([]);
  });

  it("works on an empty map", () => {
    const text = diagnostics({
      graph: { nodes: [], links: [] },
      view: "map",
      placed: 0,
      pending: 0,
    });
    expect(text).toContain("Map: 0 nodes, 0 links\n");
    expect(text).toContain("Unknown BBOT event types: none");
    expect(text).not.toContain("Browser:");
  });
});

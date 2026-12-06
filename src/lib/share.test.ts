import { describe, expect, it } from "vitest";
import type { GeoHost } from "@/lib/geo/types";
import { parseBbot } from "@/lib/graph/bbot";
import { withNote } from "@/lib/graph/notes";
import { looksLikeShare, makeShare, readShare, redactGraph, SHARE_KIND } from "@/lib/share";
import { dns, finding, ip, port, run, tech } from "@/test/bbot-fixtures";

const graph = () => {
  const me = { ...ip("192.0.2.200"), tags: ["self"] };
  const r = parseBbot(
    run([
      me,
      dns("www.example.com", { resolved: ["192.0.2.10"] }),
      ip("192.0.2.10"),
      port("192.0.2.10", 443),
      port("www.example.com", 443),
      tech("www.example.com", "nginx"),
      ip("198.51.100.7"),
      port("198.51.100.7", 3389),
      finding("198.51.100.7", "Out of scope thing", { vuln: true, severity: "HIGH" }),
      finding("www.example.com", "In scope thing", { vuln: true, severity: "MEDIUM" }),
    ]),
  );
  if (!r.ok) throw new Error("expected ok");
  return { ...r.graph, kicker: "BBOT on WSL · kali-lab · Dec 5" };
};

const geoHost = (ipAddr: string, extra: Partial<GeoHost> = {}): GeoHost => ({
  id: `geo:${ipAddr}`,
  ip: ipAddr,
  lat: 10,
  lon: 20,
  label: ipAddr,
  ports: [443],
  ...extra,
});

const all = (g: {
  nodes: { id: string; label: string; summary: string; facts: { v: string }[] }[];
}) => JSON.stringify(g);

describe("taking out what shouldn't travel", () => {
  it("drops out-of-scope hosts with their ports and findings, and your own machine", () => {
    const g = graph();
    const r = redactGraph(g, { "198.51.100.7": "out" });
    expect(r.outOfScope).toBe(1);
    expect(r.self).toBe(1);
    const text = all(r.graph);
    expect(text).not.toContain("198.51.100.7");
    expect(text).not.toContain("Out of scope thing");
    expect(text).not.toContain("192.0.2.200");
    expect(text).toContain("In scope thing");
    expect(r.graph.nodes.some((n) => n.id === "ip:192.0.2.10")).toBe(true);
    expect(r.graph.kicker).toBe("Shared from Lattice");
    // Every link still joins two nodes that are there.
    const ids = new Set(r.graph.nodes.map((n) => n.id));
    expect(r.graph.links.every((l) => ids.has(l.source) && ids.has(l.target))).toBe(true);
  });

  it("keeps everything in scope when nothing is out", () => {
    const g = graph();
    const r = redactGraph(g, {});
    expect(r.outOfScope).toBe(0);
    expect(r.graph.nodes.length).toBe(g.nodes.length - 1); // only "you are here"
  });
});

describe("the bundle", () => {
  const base = () => ({
    title: "Client A external",
    graph: graph(),
    geo: [
      geoHost("192.0.2.10"),
      geoHost("198.51.100.7"),
      geoHost("203.0.113.50", { lookup: true, label: "My connection" }),
    ],
    labels: { "192.0.2.10": "Web front", "198.51.100.7": "Their VPN", "192.0.2.200": "My laptop" },
    scope: { "198.51.100.7": "out" as const },
    marks: { "198.51.100.7": "out" as const, "192.0.2.10": "in" as const },
    rules: "*.example.com",
    notes: withNote({}, "192.0.2.10", { status: "todo", note: "try default creds" }),
    now: 5,
  });

  it("counts what goes and what was left out", () => {
    const { bundle, counts } = makeShare({
      ...base(),
      choices: { names: true, scope: true, notes: false },
    });
    expect(counts).toMatchObject({
      outOfScope: 1,
      self: 1,
      lookups: 1,
      placed: 1,
      names: 1,
      marks: 1,
      notes: 0,
    });
    expect(bundle.kind).toBe(SHARE_KIND);
    expect(bundle.labels).toEqual({ "192.0.2.10": "Web front" });
    expect(bundle.scope).toEqual({ "192.0.2.10": "in" });
    expect(bundle.rules).toBe("*.example.com");
    expect(bundle.geo.map((g) => g.ip)).toEqual(["192.0.2.10"]);
    const text = JSON.stringify(bundle);
    for (const secret of [
      "198.51.100.7",
      "203.0.113.50",
      "My connection",
      "My laptop",
      "kali-lab",
      "try default creds",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("a kept address doesn't carry the name of a host taken out", () => {
    const b = base();
    const { bundle } = makeShare({
      ...b,
      scope: { "www.example.com": "out" },
      marks: {},
      geo: [geoHost("192.0.2.10", { label: "www.example.com" })],
      choices: { names: true, scope: true, notes: true },
    });
    expect(bundle.geo.map((g) => g.label)).toEqual(["192.0.2.10"]);
    expect(JSON.stringify(bundle)).not.toContain("www.example.com");
  });

  it("sends names, scope and notes only when chosen", () => {
    const none = makeShare({ ...base(), choices: { names: false, scope: false, notes: false } });
    expect(none.bundle.labels).toEqual({});
    expect(none.bundle.scope).toEqual({});
    expect(none.bundle.rules).toBe("");
    expect(none.bundle.notes).toEqual({});
    const notes = makeShare({ ...base(), choices: { names: false, scope: false, notes: true } });
    expect(notes.bundle.notes["192.0.2.10"].note).toBe("try default creds");
  });

  it("opens again as it was saved", () => {
    const { bundle } = makeShare({ ...base(), choices: { names: true, scope: true, notes: true } });
    const text = JSON.stringify(bundle);
    expect(looksLikeShare(text)).toBe(true);
    const r = readShare(text);
    if (!r.ok) throw new Error(r.error);
    expect(r.bundle.graph.nodes.length).toBe(bundle.graph.nodes.length);
    expect(r.bundle.graph.links.length).toBe(bundle.graph.links.length);
    expect(r.bundle.labels).toEqual({ "192.0.2.10": "Web front" });
    expect(r.bundle.title).toBe("Client A external");
  });
});

describe("a run too big to draw", () => {
  it("its kept host list loses out-of-scope hosts and their names, and opens again", () => {
    const g = graph();
    const row = (address: string, names: string[] = []) => ({
      id: `ip:${address}`,
      address,
      isIp: true,
      label: address,
      names,
      ports: [443],
      services: { 443: "nginx" },
      web: [`https://${names[0] ?? address}`],
      titles: [],
      findings: [{ id: `f:${address}`, title: `Thing on ${address}`, severity: "LOW", detail: "" }],
    });
    g.hosts = [
      row("192.0.2.10", ["www.example.com", "old.example.com"]),
      row("198.51.100.7"),
      row("192.0.2.200"),
      row("203.0.113.9"),
    ];
    const { bundle, counts } = makeShare({
      title: "Big run",
      graph: g,
      geo: [],
      labels: {},
      scope: { "198.51.100.7": "out", "203.0.113.9": "out", "old.example.com": "out" },
      marks: {},
      rules: "",
      notes: {},
      choices: { names: true, scope: true, notes: true },
      now: 1,
    });
    expect(bundle.graph.hosts?.map((r) => r.address)).toEqual(["192.0.2.10"]);
    expect(bundle.graph.hosts?.[0].names).toEqual(["www.example.com"]);
    expect(counts.outOfScope).toBe(2);
    expect(counts.hosts).toBe(1);
    const text = JSON.stringify(bundle);
    for (const gone of ["198.51.100.7", "203.0.113.9", "192.0.2.200", "old.example.com"]) {
      expect(text).not.toContain(gone);
    }
    const r = readShare(text);
    if (!r.ok) throw new Error(r.error);
    expect(r.bundle.graph.hosts).toEqual(bundle.graph.hosts);
  });
});

describe("reading a shared map from someone else", () => {
  it("refuses what isn't one, and one from a newer Lattice", () => {
    expect(readShare("nope")).toMatchObject({ ok: false });
    expect(readShare('{"kind":"other"}')).toMatchObject({ ok: false });
    expect(readShare(`{"kind":"${SHARE_KIND}","version":9}`)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/newer Lattice/),
    });
    expect(readShare(`{"kind":"${SHARE_KIND}","version":1,"graph":{"nodes":[]}}`)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/nothing on it/),
    });
  });

  it("cleans text, drops bad nodes, links to nowhere and odd places", () => {
    const text = JSON.stringify({
      kind: SHARE_KIND,
      version: 1,
      title: "Evil‮ title\u0007",
      graph: {
        nodes: [
          {
            id: "ip:192.0.2.1",
            label: "a\u001b[31mb",
            kind: "host",
            facts: [{ k: "Type", v: "IP_ADDRESS" }],
            tags: [],
          },
          { id: "x", kind: "script", label: "<img src=x>" },
          { id: 5, kind: "host" },
        ],
        links: [
          { source: "ip:192.0.2.1", target: "missing", label: "x" },
          { source: "ip:192.0.2.1", target: "ip:192.0.2.1", label: "self" },
        ],
      },
      geo: [
        { id: "g", ip: "192.0.2.1", lat: 999, lon: 0, label: "x", ports: [] },
        { id: "h", ip: "192.0.2.1", lat: 1, lon: 2, label: "ok", ports: [22, 70000, "x"] },
      ],
      labels: { "192.0.2.1": "ok", __proto__: "x", "192.0.2.2": 5 },
      notes: { "192.0.2.1": { status: "pwned", at: 1 } },
    });
    const r = readShare(text);
    if (!r.ok) throw new Error(r.error);
    const b = r.bundle;
    expect(b.graph.nodes.map((n) => n.id)).toEqual(["ip:192.0.2.1"]);
    expect(b.graph.nodes[0].label.includes("")).toBe(false);
    expect([...b.title].some((c) => c === "‮" || c === "")).toBe(false);
    expect(b.graph.links.map((l) => l.target)).toEqual(["ip:192.0.2.1"]);
    expect(b.geo).toEqual([expect.objectContaining({ id: "h", ports: [22] })]);
    expect(b.labels).toEqual({ "192.0.2.1": "ok" });
    expect(b.notes).toEqual({});
  });
});

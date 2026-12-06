/**
 * Scan text is somebody else's text. These feed hosts named like Object's own members, and
 * names that carry control and direction characters, through every reader and table.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseBbot, BbotFeed } from "@/lib/graph/bbot";
import { own } from "@/lib/dict";
import { cleanGraph } from "@/lib/graph/clean";
import { parseScan } from "@/lib/graph/import";
import { loadLabels, nameFor } from "@/lib/graph/labels";
import { loadScope, scopeFor } from "@/lib/graph/scope";
import { effectiveScope, scopeCounts } from "@/lib/graph/scoperules";
import { hostRows, mapHosts } from "@/lib/graph/hosttable";
import type { GraphData } from "@/lib/graph/types";
import { parseExposure } from "@/lib/geo/exposure";
import { applyRun, emptyInventory, readRun } from "@/lib/monitor/inventory";
import { diffSnapshots, snapshotFromGraph } from "@/lib/monitor/snapshot";
import { addSnapshot, loadSnapshots } from "@/lib/monitor/store";
import { dns, finding, ip, port, run } from "@/test/bbot-fixtures";

const ch = (...codes: number[]) => String.fromCodePoint(...codes);
/** Members every plain object has, as host names. */
const NAMES = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"];
/** The BBOT reader lowercases names, so only the first two are still members once read. */
const READ_NAMES = NAMES.map((n) => n.toLowerCase());

/** A graph with one host per name, as given (the readers lowercase, a snapshot does not). */
function hostsGraph(names: string[], ports: Record<string, number[]> = {}): GraphData {
  const nodes: GraphData["nodes"] = [];
  const links: GraphData["links"] = [];
  for (const name of names) {
    nodes.push({
      id: `dns:${name}`,
      label: name,
      kind: "host",
      zone: "",
      role: "",
      summary: "",
      facts: [],
      tags: [],
    });
    for (const p of own(ports, name) ?? []) {
      nodes.push({
        id: `port:${name}:${p}/tcp`,
        label: `${p}/tcp`,
        kind: "port",
        zone: "",
        role: "",
        summary: "",
        facts: [],
        tags: [],
      });
      links.push({ source: `dns:${name}`, target: `port:${name}:${p}/tcp`, label: "open" });
    }
  }
  return { title: "t", kicker: "k", nodes, links };
}

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

function drawn(text: string): GraphData {
  const r = parseBbot(text);
  if (!r.ok) throw new Error(r.error);
  return r.graph;
}

describe("hosts named like Object's own members", () => {
  it("are drawn by the BBOT reader as ordinary hosts", () => {
    const events = READ_NAMES.flatMap((n) => [dns(n), port(n, 443), finding(n, `Odd ${n}`)]);
    const graph = drawn(run(events));
    const rows = hostRows(graph);
    expect(rows.map((r) => r.address).sort()).toEqual([...READ_NAMES].sort());
    for (const r of rows) {
      expect(r.ports).toEqual([443]);
      expect(r.findings).toHaveLength(1);
    }
    expect(
      mapHosts(graph, [])
        .map((h) => h.address)
        .sort(),
    ).toEqual([...READ_NAMES].sort());
    // And the exact names, through a graph that keeps their case.
    const exact = hostRows(hostsGraph(NAMES, { toString: [80] }));
    expect(exact.map((r) => r.address).sort()).toEqual([...NAMES].sort());
    expect(exact.find((r) => r.address === "toString")?.ports).toEqual([80]);
  });

  it("keep their own entry in a snapshot, and a diff sees them come and go", () => {
    const withAll = snapshotFromGraph(hostsGraph(NAMES), "t");
    expect(Object.keys(withAll.hosts).sort()).toEqual([...NAMES].sort());
    expect(Object.getPrototypeOf(withAll.hosts)).toBeNull();

    // A first run: every one of them is new, none is mistaken for what every object has.
    const first = diffSnapshots(null, withAll);
    expect(first.newHosts.map((h) => h.address).sort()).toEqual([...NAMES].sort());

    // A snapshot read back from storage is a plain object, with `__proto__` as an own key.
    const stored = JSON.parse(JSON.stringify(withAll)) as typeof withAll;
    expect(Object.hasOwn(stored.hosts, "__proto__")).toBe(true);
    const same = diffSnapshots(stored, withAll);
    expect(same.newHosts).toEqual([]);
    expect(same.goneHosts).toEqual([]);
    expect(same.changedHosts).toEqual([]);

    // One of them leaves, one arrives, and only a stored host named `constructor` is "there".
    const before = JSON.parse(
      JSON.stringify(snapshotFromGraph(hostsGraph(["constructor"]), "t")),
    ) as typeof withAll;
    const now = snapshotFromGraph(hostsGraph(["toString", "__proto__"]), "t");
    const diff = diffSnapshots(before, now);
    expect(diff.newHosts.map((h) => h.address).sort()).toEqual(["__proto__", "toString"]);
    expect(diff.goneHosts.map((h) => h.address)).toEqual(["constructor"]);
  });

  it("do not borrow the ports of an inherited member when the old run had none", () => {
    const before = JSON.parse(
      JSON.stringify(snapshotFromGraph(hostsGraph(["example.com"]), "t")),
    ) as ReturnType<typeof snapshotFromGraph>;
    const now = snapshotFromGraph(hostsGraph(["constructor"], { constructor: [22] }), "t");
    const diff = diffSnapshots(before, now);
    expect(diff.newHosts).toHaveLength(1);
    expect(diff.newHosts[0]).toMatchObject({ address: "constructor", newPorts: [22] });
    expect(diff.changedHosts).toEqual([]);
  });
});

describe("scope and names for those hosts", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

  it("effectiveScope keeps a mark and a verdict for each, and no other host inherits one", () => {
    const hosts = NAMES.map((address) => ({ address, names: [] as string[] }));
    const marks = JSON.parse('{"__proto__":"out","constructor":"in","toString":"out"}') as Record<
      string,
      "in" | "out"
    >;
    const { scope, info } = effectiveScope(hosts, marks, []);
    expect(scope["__proto__"]).toBe("out");
    expect(scope["constructor"]).toBe("in");
    expect(scope["toString"]).toBe("out");
    expect(scope["hasOwnProperty"]).toBeUndefined();
    expect(info["hasOwnProperty"]).toEqual({ state: "unlisted" });
    expect(info["__proto__"]).toEqual({ state: "out", by: "mark" });
    expect(scopeCounts(info, NAMES)).toEqual({ in: 1, out: 2, unlisted: 2 });
  });

  it("effectiveScope with a name that was marked but is not in this scan", () => {
    const { scope, info } = effectiveScope([], JSON.parse('{"__proto__":"in"}'), []);
    expect(scope["__proto__"]).toBe("in");
    expect(info["__proto__"]).toEqual({ state: "in", by: "mark" });
  });

  it("the scope map answers for a host that is not marked, whatever its name", () => {
    const { scope } = effectiveScope([{ address: "a.example.com", names: [] }], {}, []);
    for (const n of NAMES) expect(scopeFor(scope, `dns:${n}`)).toBeNull();
  });

  it("names and marks read back from the browser keep only what was stored", () => {
    localStorage.setItem(
      "lattice.labels",
      '{"__proto__":"Proto","constructor":"Ctor","10.0.0.2":"Pi5","bad":5}',
    );
    localStorage.setItem("lattice.scope", '{"__proto__":"out","toString":"in","x":"maybe"}');
    const labels = loadLabels();
    expect(nameFor(labels, "dns:__proto__")).toBe("Proto");
    expect(nameFor(labels, "dns:constructor")).toBe("Ctor");
    expect(nameFor(labels, "dns:toString")).toBeNull();
    expect(labels["bad"]).toBeUndefined();
    const scope = loadScope();
    expect(scopeFor(scope, "dns:__proto__")).toBe("out");
    expect(scopeFor(scope, "dns:toString")).toBe("in");
    expect(scopeFor(scope, "dns:constructor")).toBeNull();
    expect(scope["x"]).toBeUndefined();
  });

  it("the snapshot history of a target named `__proto__` or `constructor` is kept like any other", () => {
    const snap = (target: string, at: number) => ({
      ...snapshotFromGraph(drawn(run([dns("a.example.com")])), target),
      at,
    });
    for (const target of ["__proto__", "constructor", "example.com"]) {
      expect(loadSnapshots(target)).toEqual([]);
      expect(addSnapshot(snap(target, 1))).toBe(true);
      expect(addSnapshot(snap(target, 2))).toBe(true);
    }
    for (const target of ["__proto__", "constructor", "example.com"]) {
      expect(loadSnapshots(target).map((s) => s.at)).toEqual([1, 2]);
    }
    expect(loadSnapshots("toString")).toEqual([]);
  });
});

describe("the monitor's records", () => {
  it("keep a host named `__proto__` as a record, and a quiet run does not call it new twice", () => {
    const inv = emptyInventory();
    const text = run(READ_NAMES.map((n) => dns(n)));
    const first = applyRun(inv, readRun(text), { at: 1000 });
    expect(first.changes.map((c) => c.label).sort()).toEqual([...READ_NAMES].sort());
    expect(Object.keys(inv.records).sort()).toEqual(READ_NAMES.map((n) => `dns:${n}`).sort());
    const second = applyRun(inv, readRun(text), { at: 2000 });
    expect(second.changes).toEqual([]);
  });

  it("strip control and direction characters from labels, details and addresses", () => {
    const dirty = `evil${ch(0x202e)}.example.com`;
    const inv = emptyInventory();
    const text = run([
      dns(dirty, { resolved: [`192.0.2.${1}${ch(7)}`] }),
      finding("www.example.com", `Looks fine${ch(0x1b)}[2J${ch(0x2066)}\nnot really`, {
        severity: "HIGH",
      }),
    ]);
    const { changes } = applyRun(inv, readRun(text), { at: 1000 });
    const all = JSON.stringify({ inv, changes });
    for (const bad of [0x202e, 0x2066, 0x1b, 7]) expect(all).not.toContain(ch(bad));
    expect(Object.values(inv.records).find((r) => r.kind === "finding")?.detail).toBe(
      "Looks fine [2J not really",
    );
  });
});

describe("what a reader draws is clean", () => {
  const dirty = {
    host: `evil${ch(0x202e)}moc.example.com`,
    title: `Admin${ch(0x1b)}[31m panel${ch(0x2067)}`,
  };

  function assertClean(value: unknown) {
    const text = JSON.stringify(value);
    for (const code of [0x202e, 0x2066, 0x2067, 0x1b, 7, 0x200b]) {
      expect(text, code.toString(16)).not.toContain(ch(code));
    }
    // JSON writes a control character as \u00XX.
    expect(text).not.toMatch(/\\u00[01][0-9a-f]|\\u007f|\\u00[89][0-9a-f]/i);
  }

  it("the BBOT reader: labels, summaries, facts, tags and the scan's own subject", () => {
    const events = [
      dns(dirty.host),
      ip("192.0.2.5"),
      port("192.0.2.5", 80),
      finding("192.0.2.5", `${dirty.title} exposed${ch(7)}`, { severity: "HIGH", vuln: true }),
      {
        type: "URL",
        id: "URL:1",
        data: `https://192.0.2.5/${ch(0x202e)}x`,
        host: "192.0.2.5",
        scope_distance: 0,
        tags: [`tag${ch(0x2066)}`],
        module: "fixture",
      },
    ];
    const result = parseBbot(run(events, { seeds: [`seed${ch(0x202e)}.example.com`] }));
    if (!result.ok) throw new Error(result.error);
    assertClean(result);
    expect(result.graph.nodes.some((n) => n.label.includes("evil"))).toBe(true);
  });

  it("a live feed's build() is clean too", () => {
    const feed = new BbotFeed();
    feed.push(run([dns(dirty.host), finding("192.0.2.5", dirty.title)]));
    const result = feed.build();
    if (!result.ok) throw new Error(result.error);
    assertClean(result);
  });

  it("parseScan cleans an nmap result too", () => {
    const xml =
      `<?xml version="1.0"?><nmaprun scanner="nmap" args="nmap${ch(0x202e)} 192.0.2.5" start="1700000000" version="7.94">` +
      `<host><status state="up"/><address addr="192.0.2.5" addrtype="ipv4"/>` +
      `<hostnames><hostname name="evil${ch(0x202e)}.example.com" type="user"/></hostnames>` +
      `<ports><port protocol="tcp" portid="80"><state state="open"/>` +
      `<service name="http" product="Apache${ch(0x1b)}[0m httpd"/></port></ports></host>` +
      `<runstats><finished time="1700000100"/></runstats></nmaprun>`;
    const result = parseScan(xml);
    if (!result.ok) throw new Error(result.error);
    expect(result.format).toBe("nmap");
    assertClean(result);
  });

  it("the exposure reader: labels, notes, organisation and city", () => {
    const row = {
      ip_str: "192.0.2.77",
      port: 8080,
      org: `Acme${ch(0x202e)} Hosting`,
      hostnames: [`cam${ch(7)}.example.com`],
      location: {
        latitude: 52.5,
        longitude: 13.4,
        city: `Ber${ch(0x2066)}lin`,
        country_code: "DE",
      },
      vulns: { [`CVE-2020-0001${ch(0x1b)}`]: {} },
    };
    const result = parseExposure(JSON.stringify([row]));
    if (!result.ok) throw new Error(result.error);
    expect(result.geo).toHaveLength(1);
    assertClean(result);
    expect(result.geo[0].org).toBe("Acme  Hosting");
  });

  it("cleanGraph returns the same graph when there is nothing to clean", () => {
    const graph = drawn(run([dns("www.example.com"), port("www.example.com", 443)]));
    expect(cleanGraph(graph)).toBe(graph);
  });

  it("cleanGraph merges two nodes whose ids only differ by a hidden character", () => {
    const node = (id: string, label: string) => ({
      id,
      label,
      kind: "host" as const,
      zone: "",
      role: "",
      summary: "",
      facts: [],
      tags: [],
    });
    const one = `dns:x${ch(0x202e)}`;
    const two = `dns:x${ch(0x2066)}`;
    const graph: GraphData = {
      title: "t",
      kicker: "k",
      nodes: [node(one, "first"), node(two, "second"), node("dns:y", "y")],
      links: [
        { source: one, target: "dns:y", label: "a" },
        { source: two, target: "dns:y", label: "a" },
      ],
    };
    const clean = cleanGraph(graph);
    expect(clean.nodes.map((n) => n.id)).toEqual(["dns:x ", "dns:y"]);
    expect(clean.nodes[0].label).toBe("first");
    expect(clean.links).toEqual([{ source: "dns:x ", target: "dns:y", label: "a" }]);
  });
});

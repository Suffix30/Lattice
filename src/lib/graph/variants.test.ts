import { describe, expect, it } from "vitest";
import { hostRows } from "@/lib/graph/hosttable";
import type { GraphData } from "@/lib/graph/types";
import {
  findVariants,
  MIN_SCORE,
  newestRuns,
  printRun,
  signalsOf,
  softwareOf,
  type PrintedHost,
} from "@/lib/graph/variants";
import { snapshotFromGraph, withoutPrints, type Snapshot } from "@/lib/monitor/snapshot";

const FAV = "-1840324437";
const PAGE = "a".repeat(64);

function run(target: string, at: number, hosts: Snapshot["hosts"]): Snapshot {
  return { target, at, hosts };
}

describe("softwareOf", () => {
  it("splits a product from its version", () => {
    expect(softwareOf("Apache httpd 2.4.49 ((Unix))")).toEqual({
      product: "apache httpd",
      software: "apache httpd 2.4.49",
    });
    expect(softwareOf("nginx")).toEqual({ product: "nginx" });
    expect(softwareOf("OpenSSH v9.6p1")).toEqual({
      product: "openssh",
      software: "openssh 9.6p1",
    });
  });
  it("says nothing for a bare protocol name", () => {
    expect(softwareOf("http")).toBeNull();
    expect(softwareOf("tcpwrapped")).toBeNull();
    expect(softwareOf("  ")).toBeNull();
  });
});

describe("signalsOf", () => {
  it("reads marks, software and titles, skipping default page titles", () => {
    const s = signalsOf({
      services: { 80: "Apache httpd 2.4.49", 22: "ssh" },
      marks: { favicon: [FAV], page: [PAGE.toUpperCase()] },
      titles: ["Acme Partner Portal", "404 Not Found"],
    });
    expect(s.map((x) => `${x.kind}:${x.value}`).sort()).toEqual(
      [
        `favicon:${FAV}`,
        `page:${PAGE}`,
        "product:apache httpd",
        "software:apache httpd 2.4.49",
        "title:acme partner portal",
      ].sort(),
    );
  });
  it("survives stored data of the wrong shape", () => {
    const bad = { services: { 80: 5 }, marks: { favicon: "x" }, titles: "t" } as never;
    expect(signalsOf(bad)).toEqual([]);
  });
});

describe("findVariants", () => {
  const source = {
    signals: signalsOf({
      services: { 443: "Apache httpd 2.4.49" },
      marks: { favicon: [FAV] },
      titles: ["Acme Partner Portal"],
    }),
    findings: ["Path traversal"],
    history: "",
    address: "portal.one.example",
  };
  const other = run("import|bbot|two.example|", 2, {
    "files.two.example": {
      label: "files.two.example",
      ports: [443],
      services: { 443: "Apache httpd 2.4.49" },
      marks: { favicon: [FAV] },
    },
    "www.two.example": {
      label: "www.two.example",
      ports: [443],
      services: { 443: "Apache httpd 2.4.62" },
    },
    "done.two.example": {
      label: "done.two.example",
      ports: [443],
      services: { 443: "Apache httpd 2.4.49" },
      findings: ["HIGH|Path traversal"],
    },
  });
  const here: PrintedHost[] = [
    {
      program: "This map",
      history: "",
      at: 1,
      address: "portal.one.example",
      label: "portal.one.example",
      signals: source.signals,
      findings: ["path traversal"],
    },
  ];

  it("ranks hosts built the same way, and leaves out the host searched from", () => {
    const hosts = [...here, ...printRun(other, "Two")];
    const r = findVariants(source, hosts, 2);
    expect(r.hits.map((h) => h.address)).toEqual(["files.two.example", "done.two.example"]);
    const top = r.hits[0];
    expect(top.program).toBe("Two");
    expect(top.alreadyFound).toBe(false);
    expect(top.shared.map((s) => s.kind)).toEqual(["favicon", "software"]);
    // The product is counted once, through the software that names its version.
    expect(top.shared.some((s) => s.kind === "product")).toBe(false);
    expect(r.hits[1].alreadyFound).toBe(true);
    // Only the product in common: too little to list.
    expect(r.hits.some((h) => h.address === "www.two.example")).toBe(false);
    expect(r.hosts).toBe(4);
  });

  it("counts a signal shared by many hosts for less", () => {
    const many = run(
      "k",
      1,
      Object.fromEntries(
        Array.from({ length: 60 }, (_, i) => [
          `h${i}.example`,
          { label: `h${i}`, ports: [443], services: { 443: "Apache httpd 2.4.49" } },
        ]),
      ),
    );
    const r = findVariants(source, printRun(many, "Many"), 1);
    expect(r.carriers).toMatchObject({ "software\u0000apache httpd 2.4.49": 60 });
    // 4 × 2/√61 is under the bar: a common build alone isn't a lead.
    expect(r.hits).toEqual([]);
    expect(4 * (2 / Math.sqrt(61))).toBeLessThan(MIN_SCORE);
  });
});

describe("newestRuns", () => {
  it("keeps one run per history, the newest, wherever it was found", () => {
    const old = run("k", 1, {});
    const newer = run("k", 5, {});
    const got = newestRuns([
      { program: "browser", histories: { k: [old] } },
      { program: "Project", histories: { k: [newer] } },
    ]);
    expect(got).toEqual([{ program: "Project", snap: newer }]);
  });
});

const BLANK = { zone: "", role: "", summary: "", tags: [], facts: [] };

describe("snapshots keep what variants compare", () => {
  const graph: GraphData = {
    title: "t",
    kicker: "k",
    nodes: [
      { ...BLANK, id: "dns:app.example", label: "app.example", kind: "host" },
      {
        ...BLANK,
        id: "web:https://app.example",
        label: "https://app.example",
        kind: "web",
        facts: [
          { k: "Favicon hash", v: FAV },
          { k: "Title", v: "Acme Partner Portal" },
        ],
      },
    ],
    links: [{ source: "dns:app.example", target: "web:https://app.example", label: "serves" }],
  };

  it("carries the marks and titles of a host's sites, and drops them from older runs", () => {
    const rows = hostRows(graph);
    expect(rows[0].marks).toEqual({ favicon: [FAV] });
    const snap = snapshotFromGraph(graph, "k");
    expect(snap.hosts["app.example"].marks).toEqual({ favicon: [FAV] });
    expect(snap.hosts["app.example"].titles).toEqual(["Acme Partner Portal"]);
    const slim = withoutPrints(snap);
    expect(slim.hosts["app.example"].marks).toBeUndefined();
    expect(slim.hosts["app.example"].titles).toBeUndefined();
    expect(slim.hosts["app.example"].ports).toEqual([]);
  });
});

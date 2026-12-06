import { describe, expect, it } from "vitest";
import { parseScan } from "@/lib/graph/import";
import { sampleRuns, sampleTimeline } from "@/lib/monitor/sample";
import { stateAt } from "@/lib/monitor/timeline";
import { takeoverLeads } from "@/lib/graph/takeover";
import { applyRun, emptyInventory, readRun } from "@/lib/monitor/inventory";
import { diffSnapshots, snapshotFromGraph } from "@/lib/monitor/snapshot";
import { findVariants, printRun, signalsOf } from "@/lib/graph/variants";

function snap(text: string) {
  const parsed = parseScan(text);
  if (!parsed.ok) throw new Error(parsed.error);
  expect(parsed.scan?.finished).toBe(true);
  return snapshotFromGraph(parsed.graph, "sample");
}

describe("sample history", () => {
  const [one, two, three] = sampleRuns().map(snap);

  it("has five finished runs of one made-up target", () => {
    expect(sampleRuns()).toHaveLength(5);
    const ips =
      sampleRuns()
        .join("")
        .match(/[0-9]{1,3}([.][0-9]{1,3}){3}/g) ?? [];
    expect(ips.length).toBeGreaterThan(0);
    // Only addresses reserved for documentation.
    expect(ips.every((ip) => /^(192.0.2|198.51.100|203.0.113)./.test(ip))).toBe(true);
  });

  it("shows a new host and a new port between runs one and two", () => {
    const d = diffSnapshots(one, two);
    expect(d.newHosts.map((h) => h.address)).toContain("staging.northwind.example");
    expect(d.changedHosts.some((h) => h.newPorts.includes(8443))).toBe(true);
  });

  it("shows new, changed and gone between runs two and three", () => {
    const d = diffSnapshots(two, three);
    expect(d.newHosts.map((h) => h.address)).toContain("jenkins.northwind.example");
    expect(d.goneHosts.map((h) => h.address)).toContain("ftp.northwind.example");
    expect(d.changedHosts.some((h) => h.closedPorts.includes(8080))).toBe(true);
  });

  it("leaves a name pointing at a deleted Heroku app in the last run", () => {
    const runs = sampleRuns();
    const last = parseScan(runs[4]);
    if (!last.ok) throw new Error(last.error);
    expect(takeoverLeads(last.graph).map((l) => [l.name, l.level])).toEqual([
      ["promo.northwind.example", "likely"],
      ["docs.northwind.example", "candidate"],
    ]);
    // A watch hears of it as a new finding in that run, not before.
    const inv = emptyInventory();
    runs.slice(0, 4).forEach((t, i) => applyRun(inv, readRun(t), { at: i, quiet: true }));
    const { changes } = applyRun(inv, readRun(runs[4]), { at: 4 });
    expect(changes.some((c) => c.kind === "finding" && c.type === "new")).toBe(true);
  });
});

describe("sample variants", () => {
  it("finds the second Jenkins as a variant of the one with a finding", () => {
    const last = snap(sampleRuns()[4]);
    const jenkins = last.hosts["jenkins.northwind.example"];
    expect(jenkins.findings?.some((f) => f.startsWith("HIGH|Jenkins"))).toBe(true);
    const r = findVariants(
      {
        signals: signalsOf(jenkins),
        findings: ["Jenkins script console without login"],
        history: "sample",
        address: "jenkins.northwind.example",
      },
      printRun(last, "Northwind"),
      1,
    );
    expect(r.hits.map((h) => [h.address, h.alreadyFound])).toEqual([
      ["build.northwind.example", false],
    ]);
    expect(r.hits[0].shared.map((s) => s.kind)).toEqual(["favicon", "title"]);
  });
});

describe("sample timeline", () => {
  const now = Date.UTC(2026, 11, 5, 12);
  const sample = sampleTimeline(now);
  const at = (i: number, key: string) => stateAt(sample.records, sample.runs, i).states.get(key);

  it("has a run a week, the last one now", () => {
    expect(sample.runs).toHaveLength(5);
    expect(sample.runs.at(-1)).toBe(now);
    expect(sample.runs[1] - sample.runs[0]).toBe(7 * 86_400_000);
  });

  it("brings hosts in, rings them, and ghosts the FTP host once it is declared gone", () => {
    const staging = "dns:staging.northwind.example";
    expect([0, 1, 2].map((i) => at(i, staging))).toEqual([undefined, "new", "seen"]);
    const ftp = "dns:ftp.northwind.example";
    expect([0, 1, 2, 3, 4].map((i) => at(i, ftp))).toEqual([
      "seen",
      "seen",
      "seen",
      "ghost",
      "ghost",
    ]);
    expect(at(4, "dns:grafana.northwind.example")).toBe("new");
  });

  it("keeps the gone host in the text, so it can be laid out once", () => {
    expect(sample.text).toContain("ftp.northwind.example");
  });

  it("places every address on the globe, with documentation addresses only", () => {
    const ips = new Set(
      sampleRuns()
        .join("")
        .match(/[0-9]{1,3}([.][0-9]{1,3}){3}/g),
    );
    expect(new Set(sample.geo.map((h) => h.ip))).toEqual(ips);
    expect(sample.geo.every((h) => /^(192.0.2|198.51.100|203.0.113)./.test(h.ip))).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import type { GraphData, GraphNode } from "@/lib/graph/types";
import {
  diffSnapshots,
  diffSummary,
  rankChanges,
  snapshotFromGraph,
  type HostChange,
  type Snapshot,
} from "@/lib/monitor/snapshot";

const node = (id: string, kind: GraphNode["kind"], label: string, facts = {}): GraphNode =>
  ({
    id,
    kind,
    label,
    role: "",
    zone: "",
    summary: "",
    facts: Object.entries(facts).map(([k, v]) => ({ k, v })),
  }) as GraphNode;

function graph(findings: Array<[string, string]>, web: string[] = []): GraphData {
  const nodes: GraphNode[] = [node("ip:198.51.100.7", "host", "198.51.100.7")];
  const links: GraphData["links"] = [];
  findings.forEach(([severity, title], i) => {
    nodes.push(node(`finding:${i}`, "finding", title, { Severity: severity }));
    links.push({ source: "ip:198.51.100.7", target: `finding:${i}`, label: "finding" });
  });
  for (const u of web) {
    nodes.push(node(`web:${u}`, "web", u));
    links.push({ source: "ip:198.51.100.7", target: `web:${u}`, label: "serves" });
  }
  return { title: "t", kicker: "k", nodes, links } as unknown as GraphData;
}

describe("snapshots with findings and web origins", () => {
  it("reports a new finding and a new web origin on a known host", () => {
    const a = snapshotFromGraph(graph([["LOW", "Banner"]]), "t");
    const b = snapshotFromGraph(
      graph(
        [
          ["LOW", "Banner"],
          ["HIGH", "Default password"],
        ],
        ["https://198.51.100.7:8443"],
      ),
      "t",
    );
    const d = diffSnapshots(a, b);
    expect(d.changedHosts).toHaveLength(1);
    expect(d.changedHosts[0].newFindings).toEqual([
      { severity: "HIGH", title: "Default password" },
    ]);
    expect(d.changedHosts[0].newWeb).toEqual(["https://198.51.100.7:8443"]);
    expect(d.counts).toMatchObject({ newFindings: 1, highFindings: 1, newWeb: 1 });
    expect(diffSummary(d)).toBe("+1 high finding · +1 web origin");
  });

  it("never calls findings new against a run saved before they were kept", () => {
    const old: Snapshot = {
      target: "t",
      at: 1,
      hosts: { "198.51.100.7": { label: "198.51.100.7", ports: [], services: {} } },
    };
    const d = diffSnapshots(old, snapshotFromGraph(graph([["HIGH", "x"]]), "t"));
    expect(d.changedHosts).toEqual([]);
    expect(diffSummary(d)).toBeNull();
  });

  it("splits high findings from the rest in the summary", () => {
    const a = snapshotFromGraph(graph([]), "t");
    const b = snapshotFromGraph(
      graph([
        ["CRITICAL", "a"],
        ["MEDIUM", "b"],
        ["INFO", "c"],
      ]),
      "t",
    );
    expect(diffSummary(diffSnapshots(a, b))).toBe("+1 high finding · +2 other findings");
  });
});

const change = (address: string, over: Partial<HostChange> = {}): HostChange => ({
  address,
  label: address,
  status: "changed",
  newPorts: [],
  closedPorts: [],
  newServices: [],
  newFindings: [],
  newWeb: [],
  ...over,
});

describe("ranking changes", () => {
  it("puts findings first, then in-scope hosts, then risky ports; out of scope sinks", () => {
    const list = [
      change("a.example", { newPorts: [8080] }),
      change("b.example", { newPorts: [3389] }),
      change("c.example", { status: "new" }),
      change("d.example", { newFindings: [{ severity: "LOW", title: "x" }] }),
      change("e.example", { newFindings: [{ severity: "HIGH", title: "y" }] }),
      change("f.example", { newFindings: [{ severity: "HIGH", title: "z" }] }),
    ];
    const scope: Record<string, "in" | "out"> = { "c.example": "in", "f.example": "out" };
    expect(rankChanges(list, (a) => scope[a]).map((h) => h.address)).toEqual([
      "e.example",
      "d.example",
      "c.example",
      "b.example",
      "a.example",
      "f.example",
    ]);
  });
});

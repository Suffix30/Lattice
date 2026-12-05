import { describe, expect, it } from "vitest";
import { parseScan } from "@/lib/graph/import";
import { sampleRuns } from "@/lib/monitor/sample";
import { diffSnapshots, snapshotFromGraph } from "@/lib/monitor/snapshot";

function snap(text: string) {
  const parsed = parseScan(text);
  if (!parsed.ok) throw new Error(parsed.error);
  expect(parsed.scan?.finished).toBe(true);
  return snapshotFromGraph(parsed.graph, "sample");
}

describe("sample history", () => {
  const [one, two, three] = sampleRuns().map(snap);

  it("has three finished runs of one made-up target", () => {
    expect(sampleRuns()).toHaveLength(3);
    const ips =
      sampleRuns()
        .join("")
        .match(/[0-9]{1,3}([.][0-9]{1,3}){3}/g) ?? [];
    expect(ips.length).toBeGreaterThan(0);
    // Only addresses reserved for documentation.
    expect(ips.every((ip) => ip.startsWith("192.0.2.") || ip.startsWith("198.51.100."))).toBe(true);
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
});

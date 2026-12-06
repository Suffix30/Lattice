import { describe, expect, it } from "vitest";
import { diffFromRun } from "@/lib/monitor/rundiff";
import { emptyTally, type Change } from "@/lib/monitor/inventory";
import type { RunRecord } from "@/lib/monitor/watches.server";

const run = (changes: Change[], over: Partial<RunRecord> = {}): RunRecord => ({
  key: "k",
  dir: "d",
  scan: "s",
  subject: "example.com",
  at: 1,
  events: 1,
  hosts: 1,
  ports: 0,
  baseline: false,
  quiet: false,
  tally: emptyTally(),
  changes,
  more: 0,
  ...over,
});

describe("diffFromRun", () => {
  it("has nothing to compare for a baseline or an earlier run", () => {
    expect(diffFromRun(run([], { baseline: true }))).toBeNull();
    expect(diffFromRun(run([], { quiet: true }))).toBeNull();
  });

  it("sorts hosts and ports into new, changed and gone", () => {
    const d = diffFromRun(
      run([
        { type: "new", kind: "host", key: "dns:new.example.com", label: "new.example.com" },
        { type: "new", kind: "port", key: "port:new.example.com:443/tcp", label: "x" },
        { type: "new", kind: "port", key: "port:www.example.com:8443/tcp", label: "x" },
        { type: "gone", kind: "host", key: "dns:old.example.com", label: "old.example.com" },
        { type: "gone", kind: "port", key: "port:old.example.com:21/tcp", label: "x" },
        { type: "back", kind: "host", key: "dns:back.example.com", label: "back.example.com" },
      ]),
    );
    expect(d?.newHosts.map((h) => [h.address, h.newPorts])).toEqual([
      ["new.example.com", [443]],
      ["back.example.com", []],
    ]);
    expect(d?.newHosts[1].label).toBe("back.example.com (back)");
    expect(d?.changedHosts.map((h) => [h.address, h.newPorts])).toEqual([
      ["www.example.com", [8443]],
    ]);
    expect(d?.goneHosts.map((h) => [h.address, h.closedPorts])).toEqual([
      ["old.example.com", [21]],
    ]);
    expect(d?.counts).toMatchObject({ newHosts: 2, goneHosts: 1, newPorts: 2, closedPorts: 1 });
  });

  it("puts new findings and web origins on their host", () => {
    const d = diffFromRun(
      run([
        {
          type: "new",
          kind: "finding",
          key: "finding:finding:www.example.com/admin|default login",
          label: "Default login on www.example.com",
          severity: "HIGH",
        },
        {
          type: "new",
          kind: "web",
          key: "web:https://www.example.com:8443",
          label: "https://www.example.com:8443",
        },
      ]),
    );
    expect(d?.changedHosts).toHaveLength(1);
    expect(d?.changedHosts[0]).toMatchObject({
      address: "www.example.com",
      newFindings: [{ severity: "HIGH", title: "Default login on www.example.com" }],
      newWeb: ["https://www.example.com:8443"],
    });
    expect(d?.counts).toMatchObject({ newFindings: 1, highFindings: 1, newWeb: 1 });
  });
});

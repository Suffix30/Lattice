import { describe, expect, it } from "vitest";
import { parseScan } from "@/lib/graph/import";
import { applyRun, emptyInventory, readRun, type Inventory } from "@/lib/monitor/inventory";
import {
  eventsForRecords,
  indexGraph,
  modelFrom,
  namesByAddress,
  playDuration,
  playIndex,
  stateAt,
  timeGeo,
  visibilityAt,
  type TimeRecord,
} from "@/lib/monitor/timeline";
import { dns, ip, port, run } from "@/test/bbot-fixtures";

const names = (...list: string[]) => list.map((n) => dns(n));
const DAY = 86_400_000;

/** Fold runs one a day apart, as a watch would, and return the inventory and the run times. */
function history(runs: string[]): { inv: Inventory; times: number[] } {
  const inv = emptyInventory();
  const times = runs.map((_, i) => (i + 1) * DAY);
  runs.forEach((r, i) => applyRun(inv, readRun(r), { at: times[i] }));
  return { inv, times };
}

const states = (inv: Inventory, times: number[], i: number, key: string) =>
  stateAt(modelFrom(inv, times), times, i).states.get(key);

describe("what a watch looked like at one run", () => {
  it("hides what has not been seen yet and rings what is new in that run", () => {
    const { inv, times } = history([
      run(names("a.example.com")),
      run(names("a.example.com", "b.example.com")),
      run(names("a.example.com", "b.example.com", "c.example.com")),
    ]);
    const records = modelFrom(inv, times);
    const one = stateAt(records, times, 0);
    expect(one.states.get("dns:a.example.com")).toBe("seen");
    expect(one.states.has("dns:b.example.com")).toBe(false);
    const two = stateAt(records, times, 1);
    expect(two.states.get("dns:b.example.com")).toBe("new");
    expect(two.states.get("dns:a.example.com")).toBe("seen");
    expect(two.states.has("dns:c.example.com")).toBe(false);
    expect(stateAt(records, times, 2).states.get("dns:b.example.com")).toBe("seen");
  });

  it("calls nothing in the first run new: it is the baseline", () => {
    const { inv, times } = history([run(names("a.example.com", "b.example.com")), run([])]);
    const first = stateAt(modelFrom(inv, times), times, 0);
    expect([...first.states.values()]).toEqual(["seen", "seen"]);
    expect(first.counts.fresh).toBe(0);
  });

  it("never ghosts a host that goes missing for one run and returns", () => {
    const { inv, times } = history([
      run(names("a.example.com", "flicker.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com", "flicker.example.com")),
      run(names("a.example.com", "flicker.example.com")),
    ]);
    for (let i = 0; i < times.length; i++) {
      expect(states(inv, times, i, "dns:flicker.example.com")).toBe("seen");
    }
  });

  it("ghosts a host from the run it was declared gone, after two misses", () => {
    const { inv, times } = history([
      run(names("a.example.com", "old.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com")),
    ]);
    expect(states(inv, times, 0, "dns:old.example.com")).toBe("seen");
    // One miss is not yet gone.
    expect(states(inv, times, 1, "dns:old.example.com")).toBe("seen");
    expect(states(inv, times, 2, "dns:old.example.com")).toBe("ghost");
    expect(states(inv, times, 3, "dns:old.example.com")).toBe("ghost");
    const counts = stateAt(modelFrom(inv, times), times, 3).counts;
    expect(counts).toMatchObject({ hosts: 1, gone: 1 });
  });

  it("shows a host that came back after being gone as back, and not ghosted again", () => {
    const { inv, times } = history([
      run(names("a.example.com", "old.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com", "old.example.com")),
      run(names("a.example.com", "old.example.com")),
    ]);
    // The record is no longer gone, yet it is still ghosted for the runs it was gone.
    expect(inv.records["dns:old.example.com"].gone).toBe(false);
    expect(states(inv, times, 2, "dns:old.example.com")).toBe("ghost");
    expect(states(inv, times, 3, "dns:old.example.com")).toBe("back");
    expect(states(inv, times, 4, "dns:old.example.com")).toBe("seen");
    expect(stateAt(modelFrom(inv, times), times, 3).counts.fresh).toBe(1);
  });

  it("ghosts a host again if it goes a second time", () => {
    const keep = run(names("a.example.com", "x.example.com"));
    const lose = run(names("a.example.com"));
    const { inv, times } = history([keep, lose, lose, keep, lose, lose]);
    const at = (i: number) => states(inv, times, i, "dns:x.example.com");
    expect([0, 1, 2, 3, 4, 5].map(at)).toEqual(["seen", "seen", "ghost", "back", "seen", "ghost"]);
  });

  it("counts a port with its host once, and a new port on a known host on its own", () => {
    const { inv, times } = history([
      run([dns("a.example.com"), port("a.example.com", 80)]),
      run([dns("a.example.com"), port("a.example.com", 80), port("a.example.com", 8443)]),
      run([
        dns("a.example.com"),
        dns("b.example.com"),
        port("a.example.com", 80),
        port("a.example.com", 8443),
        port("b.example.com", 443),
      ]),
    ]);
    const records = modelFrom(inv, times);
    expect(stateAt(records, times, 1).counts).toEqual({ hosts: 1, ports: 2, fresh: 1, gone: 0 });
    // b is new with its own port: one thing that is new, not two.
    expect(stateAt(records, times, 2).counts).toEqual({ hosts: 2, ports: 3, fresh: 1, gone: 0 });
  });

  it("leaves addresses out of the counts and rings of a watch on names", () => {
    const { inv, times } = history([
      run([dns("a.example.com", { resolved: ["192.0.2.1"] }), ip("192.0.2.1")]),
      run([
        dns("a.example.com", { resolved: ["192.0.2.1"] }),
        ip("192.0.2.1"),
        dns("b.example.com", { resolved: ["192.0.2.2"] }),
        ip("192.0.2.2"),
      ]),
    ]);
    const records = modelFrom(inv, times);
    expect(stateAt(records, times, 1, { namesOnly: true }).counts.hosts).toBe(2);
    expect(stateAt(records, times, 1).counts.hosts).toBe(4);
  });

  it("answers for records kept before gone spans existed", () => {
    const times = [1 * DAY, 2 * DAY, 3 * DAY, 4 * DAY];
    const records: Record<string, TimeRecord> = {
      // Declared gone at the second run after its last one, with no span kept.
      "dns:old.example.com": { kind: "dns", first: 1 * DAY, scoped: true, gone: true, last: DAY },
      "dns:ok.example.com": { kind: "dns", first: 1 * DAY, scoped: true },
    };
    const at = (i: number) => stateAt(records, times, i).states.get("dns:old.example.com");
    expect([0, 1, 2, 3].map(at)).toEqual(["seen", "seen", "ghost", "ghost"]);
  });

  it("is not changed by an inventory that keeps no spans for a record that was never gone", () => {
    const { inv, times } = history([run(names("a.example.com")), run(names("a.example.com"))]);
    expect(inv.records["dns:a.example.com"].goneSpans).toBeUndefined();
    expect(states(inv, times, 1, "dns:a.example.com")).toBe("seen");
  });
});

describe("playing the history", () => {
  it("plays a month in about ten seconds whatever the number of runs", () => {
    for (const n of [8, 31, 120, 1000]) expect(playDuration(n)).toBe(10_000);
    expect(playIndex(0, 0, 31)).toBe(0);
    expect(playIndex(5_000, 0, 31)).toBe(15);
    expect(playIndex(10_000, 0, 31)).toBe(30);
    expect(playIndex(99_000, 0, 31)).toBe(30);
    expect(playIndex(10_000, 0, 1000)).toBe(999);
  });

  it("keeps the pace when it starts part-way, and a few runs get a calmer pace", () => {
    expect(playIndex(2_000, 10, 31)).toBe(16);
    expect(playDuration(3)).toBe(3_000);
    expect(playIndex(1_500, 0, 3)).toBe(1);
    expect(playIndex(0, 0, 1)).toBe(0);
  });
});

describe("what is drawn", () => {
  const graphOf = (text: string) => {
    const parsed = parseScan(text);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.graph;
  };

  it("lays out the full set once: synthesized events bring back hosts the last run lacks", () => {
    const { inv } = history([
      run(names("a.example.com", "old.example.com")),
      run(names("a.example.com")),
      run(names("a.example.com")),
    ]);
    const extra = eventsForRecords(inv, (r) => r.misses > 0);
    const graph = graphOf(run(names("a.example.com")) + extra);
    expect(graph.nodes.map((n) => n.id).sort()).toEqual([
      "dns:a.example.com",
      "dns:old.example.com",
    ]);
  });

  it("hides, ghosts and rings nodes, and takes hanging nodes along with their host", () => {
    const { inv, times } = history([
      run([dns("a.example.com"), port("a.example.com", 80)]),
      run([dns("a.example.com"), dns("b.example.com"), port("a.example.com", 80)]),
      run([dns("a.example.com"), port("a.example.com", 80)]),
      run([dns("a.example.com"), port("a.example.com", 80)]),
    ]);
    const records = modelFrom(inv, times);
    const graph = graphOf(
      run([dns("a.example.com"), port("a.example.com", 80)]) +
        eventsForRecords(inv, (r) => r.misses > 0),
    );
    const index = indexGraph(graph);
    const at = (i: number) => visibilityAt(index, records, stateAt(records, times, i));
    expect([...at(0).hidden]).toEqual(["dns:b.example.com"]);
    expect([...at(1).fresh]).toEqual(["dns:b.example.com"]);
    expect([...at(1).hidden]).toEqual([]);
    expect([...at(2).hidden]).toEqual([]);
    expect([...at(3).ghost]).toEqual(["dns:b.example.com"]);
    expect([...at(3).fresh]).toEqual([]);
  });

  it("gives a node the inventory doesn't know the state of its host", () => {
    const records: Record<string, TimeRecord> = {
      "dns:a.example.com": { kind: "dns", first: 2 * DAY, scoped: true },
    };
    const times = [DAY, 2 * DAY];
    const graph = {
      nodes: [{ id: "dns:a.example.com" }, { id: "web:https://a.example.com" }],
      links: [{ source: "dns:a.example.com", target: "web:https://a.example.com" }],
    };
    const index = indexGraph(graph);
    expect([...visibilityAt(index, records, stateAt(records, times, 0)).hidden].sort()).toEqual([
      "dns:a.example.com",
      "web:https://a.example.com",
    ]);
    expect(visibilityAt(index, records, stateAt(records, times, 1)).hidden.size).toBe(0);
  });

  it("filters, greys and flags hosts on the globe, and the ports seen by then", () => {
    const { inv, times } = history([
      run([
        dns("a.example.com", { resolved: ["192.0.2.1"] }),
        ip("192.0.2.1"),
        port("a.example.com", 80),
      ]),
      run([
        dns("a.example.com", { resolved: ["192.0.2.1"] }),
        ip("192.0.2.1"),
        port("a.example.com", 80),
        port("a.example.com", 8443),
        dns("b.example.com", { resolved: ["192.0.2.2"] }),
        ip("192.0.2.2"),
      ]),
      run([dns("b.example.com", { resolved: ["192.0.2.2"] }), ip("192.0.2.2")]),
      run([dns("b.example.com", { resolved: ["192.0.2.2"] }), ip("192.0.2.2")]),
    ]);
    const records = modelFrom(inv, times);
    const graph = graphOf(
      run([dns("b.example.com", { resolved: ["192.0.2.2"] }), ip("192.0.2.2")]) +
        eventsForRecords(inv, (r) => r.misses > 0),
    );
    const namesOf = namesByAddress(graph);
    const hosts: Array<{ ip: string; ports: number[]; flag?: string; dim?: boolean }> = [
      { ip: "192.0.2.1", ports: [80, 8443] },
      { ip: "192.0.2.2", ports: [] },
    ];
    const at = (i: number) => timeGeo(hosts, records, stateAt(records, times, i), namesOf);
    expect(at(0).map((h) => h.ip)).toEqual(["192.0.2.1"]);
    expect(at(0)[0].ports).toEqual([80]);
    expect(at(1).map((h) => [h.ip, h.flag, h.ports.join()])).toEqual([
      ["192.0.2.1", undefined, "80,8443"],
      ["192.0.2.2", "new", ""],
    ]);
    expect(at(3).find((h) => h.ip === "192.0.2.1")?.dim).toBe(true);
  });
});

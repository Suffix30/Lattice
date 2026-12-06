import { beforeEach, describe, expect, it, vi } from "vitest";
import { addPending, dropHistory, loadPending, markReviewed } from "@/lib/monitor/review";
import type { SnapshotDiff } from "@/lib/monitor/snapshot";

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

const diff = {
  hasPrev: true,
  newHosts: [],
  goneHosts: [],
  changedHosts: [],
  counts: {
    newHosts: 1,
    goneHosts: 0,
    newPorts: 0,
    closedPorts: 0,
    newFindings: 0,
    highFindings: 0,
    newWeb: 0,
  },
} satisfies SnapshotDiff;

const run = (key: string, at: number) => ({
  key,
  title: key,
  at,
  since: at - 1,
  summary: "+1 host",
  diff,
});

describe("runs waiting for review", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

  it("keeps every run until it is marked reviewed, newest first", () => {
    addPending(run("a", 1));
    addPending(run("a", 2));
    addPending(run("a", 2));
    expect(loadPending().map((p) => p.at)).toEqual([2, 1]);
    markReviewed(["a|2"]);
    expect(loadPending().map((p) => p.at)).toEqual([1]);
    markReviewed("all");
    expect(loadPending()).toEqual([]);
  });

  it("forgets the runs of a cleared history only", () => {
    addPending(run("a", 1));
    addPending(run("b", 2));
    expect(dropHistory("a").map((p) => p.key)).toEqual(["b"]);
  });
});

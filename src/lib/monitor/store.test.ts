import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Snapshot } from "@/lib/monitor/snapshot";
import { addSnapshot, loadSnapshots } from "@/lib/monitor/store";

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

const run = (at: number, run?: string): Snapshot => ({
  target: "k",
  at,
  ...(run ? { run } : {}),
  hosts: {
    "app.example": {
      label: "app.example",
      ports: [443],
      services: {},
      marks: { favicon: ["123"] },
      titles: ["Portal"],
    },
  },
});

describe("snapshot store", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

  it("keeps fingerprints and titles on the newest run of a history only", () => {
    addSnapshot(run(1));
    addSnapshot(run(2));
    const [older, newer] = loadSnapshots("k");
    expect(older.hosts["app.example"].marks).toBeUndefined();
    expect(older.hosts["app.example"].titles).toBeUndefined();
    expect(older.hosts["app.example"].ports).toEqual([443]);
    expect(newer.hosts["app.example"].marks).toEqual({ favicon: ["123"] });
  });

  it("keeps them on the newest run when an older run is drawn again", () => {
    addSnapshot(run(1, "a"));
    addSnapshot(run(2, "b"));
    addSnapshot(run(1, "a"));
    const list = loadSnapshots("k");
    expect(list.map((s) => Boolean(s.hosts["app.example"].marks))).toEqual([false, true]);
  });
});

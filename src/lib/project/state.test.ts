import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadLabels, saveLabels } from "@/lib/graph/labels";
import { loadNotes, saveNotes, withNote } from "@/lib/graph/notes";
import { loadScope, saveScope } from "@/lib/graph/scope";
import type { Snapshot } from "@/lib/monitor/snapshot";
import { addSnapshot, loadSnapshots } from "@/lib/monitor/store";
import {
  applyProjectState,
  loadActive,
  PROJECT_KIND,
  projectSet,
  projectState,
  readProjectState,
  saveActive,
  withHistory,
  type ActiveProject,
} from "@/lib/project/state";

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

const snap = (target: string, at: number): Snapshot => ({
  target,
  at,
  run: `run-${at}`,
  hosts: { "192.0.2.10": { label: "192.0.2.10", ports: [22], services: {} } } as Snapshot["hosts"],
});

const MINE = "import|nmap|192.0.2.0/24";
const OTHER = "import|bbot|198.51.100.0/24";

describe("a project's state in this browser", () => {
  let store: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    store = memoryStorage();
    vi.stubGlobal("localStorage", store);
  });

  const active = (): ActiveProject => ({
    id: "0123456789abcdef",
    name: "Client A",
    set: projectSet("Client A"),
    keys: [],
  });

  it("holds its set and only the histories of its own runs", () => {
    saveLabels({ "192.0.2.10": "Jump box" }, "Client A");
    saveScope({ "192.0.2.10": "in" }, "Client A");
    saveNotes(withNote({}, "192.0.2.10", { status: "todo" }, 1), "Client A");
    saveLabels({ "192.168.1.1": "Home router" });
    addSnapshot(snap(MINE, 1));
    addSnapshot(snap(OTHER, 2));
    const p = withHistory(active(), MINE);
    expect(withHistory(p, MINE)).toBe(p);
    const s = projectState(p, 9);
    expect(s.kind).toBe(PROJECT_KIND);
    expect(s.set.labels).toEqual({ "192.0.2.10": "Jump box" });
    expect(Object.keys(s.histories)).toEqual([MINE]);
    expect(JSON.stringify(s)).not.toContain("Home router");
  });

  it("opens into its set and puts back its histories, leaving others alone", () => {
    saveLabels({ "192.0.2.10": "Jump box" }, "Client A");
    addSnapshot(snap(MINE, 1));
    const text = JSON.stringify(projectState(withHistory(active(), MINE)));
    store.clear();
    addSnapshot(snap(OTHER, 2));
    const r = readProjectState(text);
    if (!r.ok || !r.state) throw new Error("expected a state");
    expect(applyProjectState("Client A", r.state)).toBe(true);
    expect(loadLabels("Client A")).toEqual({ "192.0.2.10": "Jump box" });
    expect(loadScope("Client A")).toEqual({});
    expect(loadNotes("Client A")).toEqual({});
    expect(loadSnapshots(MINE).length).toBe(1);
    expect(loadSnapshots(OTHER).length).toBe(1);
  });

  it("reads nothing yet, refuses what isn't one, and checks what is", () => {
    expect(readProjectState(null)).toEqual({ ok: true, state: null });
    expect(readProjectState("nope")).toMatchObject({ ok: false });
    expect(readProjectState('{"kind":"other"}')).toMatchObject({ ok: false });
    expect(readProjectState(`{"kind":"${PROJECT_KIND}","version":7}`)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/newer Lattice/),
    });
    const r = readProjectState(
      JSON.stringify({
        kind: PROJECT_KIND,
        version: 1,
        set: { labels: { "192.0.2.1": "ok", "192.0.2.2": 3 }, scope: { a: "maybe" } },
        histories: { [MINE]: [snap(MINE, 1), snap("elsewhere", 2)], __proto__: [] },
      }),
    );
    if (!r.ok || !r.state) throw new Error("expected a state");
    expect(r.state.set.labels).toEqual({ "192.0.2.1": "ok" });
    expect(r.state.set.scope).toEqual({});
    expect(r.state.histories[MINE].length).toBe(1);
  });

  it("remembers which project is open, and forgets a damaged entry", () => {
    expect(loadActive()).toBeNull();
    saveActive(active());
    expect(loadActive()).toEqual(active());
    store.setItem("lattice.project", JSON.stringify({ ...active(), id: "../x" }));
    expect(loadActive()).toBeNull();
    saveActive(null);
    expect(store.getItem("lattice.project")).toBeNull();
  });
});

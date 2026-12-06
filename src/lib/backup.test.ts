import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKUP_KIND,
  historyTitle,
  makeBackup,
  readBackup,
  restoreBackup,
  savedData,
  sizeLabel,
} from "@/lib/backup";
import { loadLabels, saveLabels } from "@/lib/graph/labels";
import { loadNotes, saveNotes, withNote } from "@/lib/graph/notes";
import { loadScope, saveScope } from "@/lib/graph/scope";
import { loadRules, saveRules } from "@/lib/graph/scoperules";
import { loadSets, saveSets } from "@/lib/graph/sets";
import { addPending, loadPending } from "@/lib/monitor/review";
import type { Snapshot } from "@/lib/monitor/snapshot";
import { addSnapshot, allSnapshots, loadSnapshots } from "@/lib/monitor/store";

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
    keys: () => [...m.keys()],
  };
}

const snap = (target: string, at: number, ports: number[]): Snapshot => ({
  target,
  at,
  run: `run-${at}`,
  hosts: { "192.0.2.10": { label: "192.0.2.10", ports, services: {} } } as Snapshot["hosts"],
});

const HISTORY = "import|bbot|192.0.2.0/24|subdomain-enum";

function fill() {
  saveSets({ current: "Client A", names: ["Default", "Client A"] });
  saveLabels({ "192.168.1.1": "Home router" });
  saveLabels({ "192.0.2.10": "Jump box" }, "Client A");
  saveScope({ "192.0.2.10": "in", "198.51.100.7": "out" }, "Client A");
  saveRules("*.example.com\n!vpn.example.com\n# a comment", "Client A");
  saveNotes(withNote({}, "192.0.2.10", { status: "todo", note: "check RDP" }, 1), "Client A");
  addSnapshot(snap(HISTORY, 1000, [22]));
  addSnapshot(snap(HISTORY, 2000, [22, 3389]));
  addPending({
    key: HISTORY,
    title: "192.0.2.0/24",
    at: 2000,
    since: 1000,
    summary: "+1 port",
    diff: {} as never,
  });
  localStorage.setItem("lattice.queries", JSON.stringify(["port:3389"]));
  localStorage.setItem("lattice.key", "launch-key-secret-0123456789");
  localStorage.setItem("lattice.follow", JSON.stringify({ path: "/home/someone/scan.json" }));
}

describe("backup and restore", () => {
  let store: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    store = memoryStorage();
    vi.stubGlobal("localStorage", store);
  });

  it("a backup holds every set, history, review and saved search, and no secret", () => {
    fill();
    const b = makeBackup(5);
    expect(b.kind).toBe(BACKUP_KIND);
    expect(b.sets.names).toEqual(["Default", "Client A"]);
    expect(b.data["Client A"].labels).toEqual({ "192.0.2.10": "Jump box" });
    expect(b.data["Client A"].notes["192.0.2.10"].note).toBe("check RDP");
    expect(b.histories[HISTORY].length).toBe(2);
    expect(b.review.length).toBe(1);
    expect(b.queries).toEqual(["port:3389"]);
    const text = JSON.stringify(b);
    expect(text).not.toContain("launch-key-secret");
    expect(text).not.toContain("/home/someone");
  });

  it("restores into an empty browser exactly what was saved", () => {
    fill();
    const text = JSON.stringify(makeBackup());
    store.clear();
    const r = readBackup(text);
    if (!r.ok) throw new Error(r.error);
    expect(r.counts).toMatchObject({
      sets: 2,
      names: 2,
      marks: 2,
      rules: 2,
      notes: 1,
      histories: 1,
      runs: 2,
      review: 1,
      queries: 1,
    });
    expect(restoreBackup(r.backup)).toBe(true);
    expect(loadSets()).toEqual({ current: "Client A", names: ["Default", "Client A"] });
    expect(loadLabels()).toEqual({ "192.168.1.1": "Home router" });
    expect(loadScope("Client A")).toEqual({ "192.0.2.10": "in", "198.51.100.7": "out" });
    expect(loadRules("Client A")).toContain("!vpn.example.com");
    expect(loadNotes("Client A")["192.0.2.10"].status).toBe("todo");
    expect(loadSnapshots(HISTORY).map((s) => s.at)).toEqual([1000, 2000]);
    expect(loadPending().length).toBe(1);
  });

  it("replaces what is there: a set not in the backup is gone", () => {
    fill();
    const text = JSON.stringify(makeBackup());
    saveSets({ current: "Other", names: ["Default", "Client A", "Other"] });
    saveLabels({ "203.0.113.1": "Elsewhere" }, "Other");
    const r = readBackup(text);
    if (!r.ok) throw new Error(r.error);
    restoreBackup(r.backup);
    expect(loadSets().names).toEqual(["Default", "Client A"]);
    expect(loadLabels("Other")).toEqual({});
  });

  it("refuses what isn't a backup, and one from a newer Lattice", () => {
    expect(readBackup("not json")).toMatchObject({ ok: false });
    expect(readBackup('{"kind":"something"}')).toMatchObject({ ok: false });
    expect(readBackup(`{"kind":"${BACKUP_KIND}","version":99}`)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/newer Lattice/),
    });
  });

  it("keeps what is sound in a damaged backup and drops the rest", () => {
    const text = JSON.stringify({
      kind: BACKUP_KIND,
      version: 1,
      sets: { current: "Ghost", names: ["Default", "Client\u0007 A", 5, "__proto__"] },
      data: {
        Default: {
          labels: { "192.0.2.1": "ok", "192.0.2.2": 7, constructor: "a host called constructor" },
          scope: { "192.0.2.1": "in", "192.0.2.2": "maybe" },
          notes: { a: { status: "pwned", at: 1 }, b: { status: "tested", at: 1 } },
          rules: 5,
        },
      },
      histories: {
        [HISTORY]: [snap(HISTORY, 1, [22]), { target: HISTORY }, snap("elsewhere", 2, [80])],
        broken: "nope",
      },
      review: [{ id: 1 }],
      queries: ["port:22", 3],
    });
    const r = readBackup(text);
    if (!r.ok) throw new Error(r.error);
    const b = r.backup;
    expect(b.sets).toEqual({ current: "Default", names: ["Default", "Client A", "__proto__"] });
    expect(Object.keys(b.data.Default.labels).sort()).toEqual(["192.0.2.1", "constructor"]);
    expect(b.data.Default.scope).toEqual({ "192.0.2.1": "in" });
    expect(Object.keys(b.data.Default.notes)).toEqual(["b"]);
    expect(b.data.Default.rules).toBe("");
    expect(Object.keys(b.histories)).toEqual([HISTORY]);
    expect(b.histories[HISTORY].length).toBe(1);
    expect(b.review).toEqual([]);
    expect(b.queries).toEqual(["port:22"]);
    expect(Object.getPrototypeOf(b.data.Default.labels)).toBeNull();
    // A set called __proto__ is an ordinary set, kept as its own entry.
    expect(Object.hasOwn(b.data, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(b.data)).toBeNull();
  });
});

describe("what is saved", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

  it("lists histories by size with readable titles, and each set", () => {
    fill();
    addSnapshot(snap("local|nmap|198.51.100.0/24", 3000, [80]));
    const d = savedData();
    expect(d.histories.map((h) => h.title)).toContain("192.0.2.0/24 · bbot · subdomain-enum");
    expect(d.histories.find((h) => h.key === HISTORY)).toMatchObject({ runs: 2, last: 2000 });
    expect(d.sets.find((s) => s.name === "Client A")).toMatchObject({
      names: 1,
      marks: 2,
      notes: 1,
    });
    expect(d.review.runs).toBe(1);
    expect(d.total).toBeGreaterThan(0);
    expect(Object.keys(allSnapshots()).length).toBe(2);
  });

  it("titles and sizes read well", () => {
    expect(historyTitle("local|nmap|198.51.100.0/24")).toBe("local · nmap · 198.51.100.0/24");
    expect(sizeLabel(100)).toBe("200 B");
    expect(sizeLabel(10_000)).toBe("20 KB");
    expect(sizeLabel(2_000_000)).toBe("3.8 MB");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTE_MAX,
  loadNotes,
  marked,
  noteFor,
  noteKey,
  saveNotes,
  stepFrom,
  withNote,
} from "@/lib/graph/notes";
import { clearSet } from "@/lib/graph/sets";
import type { GraphNode } from "@/lib/graph/types";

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

const node = (id: string, label = id): GraphNode => ({
  id,
  label,
  kind: id.startsWith("ip:") ? "host" : "finding",
  zone: "",
  role: "",
  summary: "",
  facts: [],
  tags: [],
});

describe("statuses and notes", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

  it("keeps a host's under its address, anything else under its id", () => {
    expect(noteKey("ip:192.0.2.10")).toBe("192.0.2.10");
    expect(noteKey("dns:www.example.com")).toBe("www.example.com");
    expect(noteKey("finding:x")).toBe("finding:x");
  });

  it("sets, changes and clears a status without touching the note", () => {
    let n = withNote({}, "192.0.2.10", { status: "todo" }, 1);
    expect(n["192.0.2.10"]).toEqual({ status: "todo", at: 1 });
    n = withNote(n, "192.0.2.10", { note: "try default creds" }, 2);
    expect(n["192.0.2.10"]).toEqual({ status: "todo", note: "try default creds", at: 2 });
    n = withNote(n, "192.0.2.10", { status: null }, 3);
    expect(n["192.0.2.10"]).toEqual({ note: "try default creds", at: 3 });
    n = withNote(n, "192.0.2.10", { note: "  " }, 4);
    expect("192.0.2.10" in n).toBe(false);
  });

  it("leaves the notes it was given alone", () => {
    const before = withNote({}, "a", { status: "tested" }, 1);
    withNote(before, "a", { status: null });
    expect(before.a.status).toBe("tested");
  });

  it("cleans a note: no control characters, not too long", () => {
    const n = withNote({}, "a", { note: "line one\u0007\nline two\u001b[31m" + "x".repeat(5000) });
    // Only the line break is left; the bell and the escape become spaces.
    expect([...n.a.note!].filter((c) => c < " ")).toEqual(["\n"]);
    expect(n.a.note).toMatch(/^line one ?\nline two/);
    expect(n.a.note!.length).toBeLessThanOrEqual(NOTE_MAX);
  });

  it("stores them with the set, and forgets them when the set is cleared", () => {
    saveNotes(withNote({}, "192.0.2.10", { status: "interesting" }));
    saveNotes(withNote({}, "192.0.2.10", { status: "tested" }), "Client A");
    expect(loadNotes()["192.0.2.10"].status).toBe("interesting");
    expect(loadNotes("Client A")["192.0.2.10"].status).toBe("tested");
    clearSet("Client A");
    expect(loadNotes("Client A")).toEqual({});
  });

  it("drops what it cannot read, and keeps a name like constructor as a name", () => {
    localStorage.setItem(
      "lattice.notes",
      JSON.stringify({
        good: { status: "todo", at: 1 },
        bad: { status: "pwned", at: 1 },
        alsoBad: { note: 5, at: 1 },
        constructor: { note: "a host called constructor", at: 1 },
      }),
    );
    const n = loadNotes();
    expect(Object.keys(n).sort()).toEqual(["constructor", "good"]);
    expect(noteFor(n, "dns:constructor")?.note).toBe("a host called constructor");
    expect(noteFor(n, "dns:toString")).toBeUndefined();
    localStorage.setItem("lattice.notes", "not json");
    expect(loadNotes()).toEqual({});
  });
});

describe("stepping through with the keyboard", () => {
  const nodes = [node("ip:192.0.2.3", "c"), node("ip:192.0.2.1", "a"), node("finding:z", "z")];
  let notes = withNote({}, "192.0.2.3", { status: "todo" });
  notes = withNote(notes, "192.0.2.1", { status: "tested" });
  notes = withNote(notes, "finding:z", { status: "todo" });

  it("lists what has a status, to do first", () => {
    expect(marked(nodes, notes).map((n) => n.label)).toEqual(["c", "z", "a"]);
  });

  it("steps forward and back, and wraps round", () => {
    const list = marked(nodes, notes);
    expect(stepFrom(list, null, 1)).toBe("ip:192.0.2.3");
    expect(stepFrom(list, null, -1)).toBe("ip:192.0.2.1");
    expect(stepFrom(list, "ip:192.0.2.3", 1)).toBe("finding:z");
    expect(stepFrom(list, "ip:192.0.2.1", 1)).toBe("ip:192.0.2.3");
    expect(stepFrom(list, "ip:192.0.2.3", -1)).toBe("ip:192.0.2.1");
    expect(stepFrom(list, "not-in-list", 1)).toBe("ip:192.0.2.3");
    expect(stepFrom([], null, 1)).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadLabels, saveLabels } from "@/lib/graph/labels";
import { loadScope, saveScope } from "@/lib/graph/scope";
import { cleanSetName, clearSet, DEFAULT_SET, loadSets, saveSets } from "@/lib/graph/sets";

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

describe("named sets of names and scope marks", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

  it("keeps each set's names and marks apart", () => {
    saveLabels({ "192.168.1.1": "Home router" });
    saveScope({ "192.168.1.1": "out" });
    saveLabels({ "192.168.1.1": "Client firewall" }, "Client A");
    expect(loadLabels()).toEqual({ "192.168.1.1": "Home router" });
    expect(loadLabels("Client A")).toEqual({ "192.168.1.1": "Client firewall" });
    expect(loadScope("Client A")).toEqual({});
    expect(loadScope(DEFAULT_SET)).toEqual({ "192.168.1.1": "out" });
  });

  it("reads names stored before sets existed as the Default set", () => {
    localStorage.setItem("lattice.labels", JSON.stringify({ "10.0.0.2": "Pi5" }));
    expect(loadSets()).toEqual({ current: DEFAULT_SET, names: [DEFAULT_SET] });
    expect(loadLabels()).toEqual({ "10.0.0.2": "Pi5" });
  });

  it("remembers the set in use and always lists Default", () => {
    saveSets({ current: "Client A", names: ["Client A"] });
    expect(loadSets()).toEqual({ current: "Client A", names: [DEFAULT_SET, "Client A"] });
    saveSets({ current: "Gone", names: [DEFAULT_SET] });
    expect(loadSets().current).toBe(DEFAULT_SET);
  });

  it("clears one set without touching another", () => {
    saveLabels({ a: "x" });
    saveLabels({ a: "y" }, "Client A");
    saveScope({ a: "in" }, "Client A");
    clearSet("Client A");
    expect(loadLabels("Client A")).toEqual({});
    expect(loadScope("Client A")).toEqual({});
    expect(loadLabels()).toEqual({ a: "x" });
  });

  it("cleans set names", () => {
    expect(cleanSetName("  Client A  ")).toBe("Client A");
    expect(cleanSetName("   ")).toBeNull();
    expect(cleanSetName("a\u0007b")).toBe("ab");
    expect(cleanSetName("x".repeat(60))).toHaveLength(40);
  });
});

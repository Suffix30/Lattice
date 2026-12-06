import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isFiniteNumber,
  isRecord,
  isString,
  isStringList,
  readDict,
  readJson,
  readList,
  readText,
  removeKey,
  writeJson,
  writeText,
} from "@/lib/storage";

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

/** A storage whose every call throws, like a blocked or full one. */
function brokenStorage() {
  const boom = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  return { getItem: boom, setItem: boom, removeItem: boom, clear: boom, key: boom, length: 0 };
}

describe("checked browser storage", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("reads a value that has the right shape", () => {
    localStorage.setItem("k", JSON.stringify({ a: 1 }));
    expect(readJson("k", isRecord, null)).toEqual({ a: 1 });
    localStorage.setItem("n", "420");
    expect(readJson("n", isFiniteNumber, 7)).toBe(420);
  });

  it("gives the fallback for a missing key", () => {
    expect(readJson("nope", isRecord, null)).toBeNull();
    expect(readText("nope", "none")).toBe("none");
    expect(readDict("nope", isString)).toEqual({});
    expect(readList("nope", isString)).toEqual([]);
  });

  it("gives the fallback for text that is not JSON", () => {
    localStorage.setItem("k", "{not json");
    expect(readJson("k", isRecord, "fallback")).toBe("fallback");
    expect(readDict("k", isString)).toEqual({});
    expect(readList("k", isString)).toEqual([]);
  });

  it("gives the fallback for a value of the wrong shape", () => {
    localStorage.setItem("k", JSON.stringify(["a"]));
    expect(readJson("k", isRecord, null)).toBeNull();
    expect(readJson("k", isFiniteNumber, 3)).toBe(3);
    localStorage.setItem("k", JSON.stringify([1, "a"]));
    expect(readJson("k", isStringList, [])).toEqual([]);
    localStorage.setItem("k", JSON.stringify("text"));
    expect(readDict("k", isString)).toEqual({});
    expect(readList("k", isString)).toEqual([]);
    localStorage.setItem("k", "null");
    expect(readDict("k", isString)).toEqual({});
  });

  it("keeps only the entries and items that pass", () => {
    localStorage.setItem("d", JSON.stringify({ "192.0.2.1": "gateway.example", "192.0.2.2": 5 }));
    expect(readDict("d", isString)).toEqual({ "192.0.2.1": "gateway.example" });
    localStorage.setItem("l", JSON.stringify(["a.example", 1, null, "b.example"]));
    expect(readList("l", isString)).toEqual(["a.example", "b.example"]);
  });

  it("reads plain text, refusing text the check rejects", () => {
    localStorage.setItem("t", "hello");
    expect(readText("t", "")).toBe("hello");
    expect(readText("t", null, (s) => s.length > 10)).toBeNull();
    expect(
      readText("t", null, () => {
        throw new Error("bad check");
      }),
    ).toBeNull();
  });

  it("keeps __proto__ and constructor keys as ordinary entries", () => {
    localStorage.setItem(
      "d",
      '{"__proto__":"a.example","constructor":"b.example","toString":"c.example"}',
    );
    const t = readDict("d", isString);
    expect(Object.getPrototypeOf(t)).toBeNull();
    expect(Object.keys(t).sort()).toEqual(["__proto__", "constructor", "toString"]);
    expect(Object.hasOwn(t, "__proto__")).toBe(true);
    expect(t.constructor).toBe("b.example");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // The table writes back out with the same keys.
    expect(writeJson("out", t)).toBe(true);
    expect(JSON.parse(localStorage.getItem("out") as string)).toEqual(
      JSON.parse('{"__proto__":"a.example","constructor":"b.example","toString":"c.example"}'),
    );
  });

  it("drops a __proto__ entry that fails the check without touching the prototype", () => {
    localStorage.setItem("d", '{"__proto__":{"admin":true},"ok":"x"}');
    const t = readDict("d", isString);
    expect(Object.keys(t)).toEqual(["ok"]);
    expect(Object.getPrototypeOf(t)).toBeNull();
    expect((t as Record<string, unknown>).admin).toBeUndefined();
  });

  it("writes, reports success, and removes", () => {
    expect(writeJson("k", { a: 1 })).toBe(true);
    expect(localStorage.getItem("k")).toBe('{"a":1}');
    expect(writeText("t", "hi")).toBe(true);
    expect(localStorage.getItem("t")).toBe("hi");
    expect(removeKey("t")).toBe(true);
    expect(localStorage.getItem("t")).toBeNull();
    expect(removeKey("never-there")).toBe(true);
  });

  it("returns false for values JSON cannot hold", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(writeJson("k", loop)).toBe(false);
    expect(writeJson("k", 10n)).toBe(false);
    expect(writeJson("k", undefined)).toBe(false);
    expect(localStorage.getItem("k")).toBeNull();
  });

  it("returns false when the browser refuses a write (storage full)", () => {
    vi.stubGlobal("localStorage", {
      ...memoryStorage(),
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    });
    expect(writeJson("k", { a: 1 })).toBe(false);
    expect(writeText("k", "x")).toBe(false);
  });
});

describe("storage that throws or is missing", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never throws when every call throws", () => {
    vi.stubGlobal("localStorage", brokenStorage());
    expect(readJson("k", isRecord, "fb")).toBe("fb");
    expect(readText("k", "fb")).toBe("fb");
    expect(readDict("k", isString)).toEqual({});
    expect(readList("k", isString)).toEqual([]);
    expect(writeJson("k", 1)).toBe(false);
    expect(writeText("k", "x")).toBe(false);
    expect(removeKey("k")).toBe(false);
  });

  it("never throws when reaching localStorage itself throws", () => {
    vi.stubGlobal("localStorage", undefined);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
    try {
      expect(readJson("k", isRecord, "fb")).toBe("fb");
      expect(writeJson("k", 1)).toBe(false);
      expect(removeKey("k")).toBe(false);
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  it("treats a missing localStorage (server, tests) as empty", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(readJson("k", isRecord, "fb")).toBe("fb");
    expect(readText("k", null)).toBeNull();
    expect(writeJson("k", 1)).toBe(false);
    expect(removeKey("k")).toBe(false);
  });

  it("falls back when getItem returns something that is not text", () => {
    vi.stubGlobal("localStorage", { ...memoryStorage(), getItem: () => 5 });
    expect(readJson("k", isFiniteNumber, 9)).toBe(9);
  });
});

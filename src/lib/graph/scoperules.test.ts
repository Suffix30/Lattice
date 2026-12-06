import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  effectiveScope,
  loadRules,
  markOf,
  readRules,
  ruleVerdict,
  saveRules,
  scopeCounts,
} from "@/lib/graph/scoperules";
import { clearSet } from "@/lib/graph/sets";

const RULES = readRules(`# Program scope
*.example.com
example.com
192.0.2.0/24
!dev.example.com
!192.0.2.66
`).rules;

describe("scope rules", () => {
  it("says in, out or unlisted, with the rule that decided it", () => {
    expect(ruleVerdict(["www.example.com"], RULES)).toEqual({
      state: "in",
      by: "rule",
      rule: "*.example.com",
    });
    expect(ruleVerdict(["example.com"], RULES)).toMatchObject({ state: "in", rule: "example.com" });
    expect(ruleVerdict(["192.0.2.10"], RULES)).toMatchObject({ state: "in", rule: "192.0.2.0/24" });
    expect(ruleVerdict(["dev.example.com"], RULES)).toMatchObject({
      state: "out",
      rule: "!dev.example.com",
    });
    expect(ruleVerdict(["198.51.100.7"], RULES)).toEqual({ state: "unlisted" });
    expect(ruleVerdict(["notexample.com"], RULES)).toEqual({ state: "unlisted" });
  });

  it("takes a name out when the address it points at is excluded", () => {
    expect(ruleVerdict(["app.example.com", "192.0.2.66"], RULES)).toMatchObject({
      state: "out",
      rule: "!192.0.2.66",
    });
  });

  it("lets a mark set by hand win over the rules", () => {
    const { scope, info } = effectiveScope(
      [
        { address: "dev.example.com", names: [] },
        { address: "198.51.100.7", names: [] },
        { address: "www.example.com", names: [] },
      ],
      { "dev.example.com": "in" },
      RULES,
    );
    expect(info["dev.example.com"]).toEqual({ state: "in", by: "mark" });
    expect(markOf(info["dev.example.com"])).toBe("in");
    expect(markOf(info["www.example.com"])).toBeNull();
    expect(scope).toEqual({ "dev.example.com": "in", "www.example.com": "in" });
    expect(scopeCounts(info, ["dev.example.com", "198.51.100.7", "www.example.com"])).toEqual({
      in: 2,
      out: 0,
      unlisted: 1,
    });
  });

  it("keeps marks working when there are no rules", () => {
    const { scope } = effectiveScope(
      [{ address: "192.0.2.1", names: [] }],
      { "192.0.2.9": "out" },
      [],
    );
    expect(scope).toEqual({ "192.0.2.9": "out" });
  });

  it("reports lines it can't read, and still uses the rest", () => {
    const r = readRules("*.example.com\nnot a rule\n");
    expect(r.rules).toHaveLength(1);
    expect(r.problems).toEqual(['Line 2 isn\'t a name, *.name, address or range: "not a rule".']);
  });
});

describe("stored rules", () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    });
  });

  it("are kept per set and cleared with it", () => {
    saveRules("*.example.com");
    saveRules("192.0.2.0/24", "Client A");
    expect(loadRules()).toBe("*.example.com");
    expect(loadRules("Client A")).toBe("192.0.2.0/24");
    clearSet("Client A");
    expect(loadRules("Client A")).toBe("");
    expect(loadRules()).toBe("*.example.com");
  });
});

import { describe, expect, it } from "vitest";
import { driftReason, hostNames } from "@/lib/monitor/drift";

describe("hostname drift", () => {
  it("only names can drift", () => {
    expect(hostNames(["127.0.0.1", "192.0.2.0/28", "B.example", "a.example", "b.example"])).toEqual(
      ["a.example", "b.example"],
    );
  });

  it("allows the same addresses, or fewer, in any order", () => {
    expect(driftReason("a.example", ["192.0.2.1", "192.0.2.2"], ["192.0.2.2", "192.0.2.1"])).toBe(
      null,
    );
    expect(driftReason("a.example", ["192.0.2.1", "192.0.2.2"], ["192.0.2.2"])).toBe(null);
  });

  it("names a new address, and a name that no longer resolves", () => {
    expect(driftReason("a.example", ["192.0.2.1"], ["192.0.2.1", "198.51.100.9"])).toMatch(
      /a\.example now resolves to 198\.51\.100\.9.*accepted \(192\.0\.2\.1\)/,
    );
    expect(driftReason("a.example", ["192.0.2.1"], [])).toMatch(/no longer resolves/);
  });
});

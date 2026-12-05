import { describe, expect, it } from "vitest";
import { describeChange, importance, rank } from "@/lib/monitor/importance";
import type { Change } from "@/lib/monitor/inventory";

const c = (
  type: Change["type"],
  kind: Change["kind"],
  label: string,
  severity?: string,
): Change => ({ type, kind, key: `${kind}:${label}`, label, ...(severity ? { severity } : {}) });

describe("importance", () => {
  it("puts a new finding first, then a new web origin or host, then a port, then technology, then gone", () => {
    const list = [
      c("gone", "host", "g.example.com"),
      c("new", "tech", "t"),
      c("new", "port", "p"),
      c("new", "host", "h.example.com"),
      c("new", "web", "https://w.example.com"),
      c("new", "finding", "f", "LOW"),
    ];
    expect(rank(list).map((x) => x.kind)).toEqual([
      "finding",
      "host",
      "web",
      "port",
      "tech",
      "host",
    ]);
    expect(rank(list).at(-1)?.type).toBe("gone");
  });

  it("ranks a worse finding above a milder one, and any new finding above a new host", () => {
    const sorted = rank([
      c("new", "host", "a.example.com"),
      c("new", "finding", "info", "INFO"),
      c("new", "finding", "crit", "CRITICAL"),
      c("new", "finding", "unrated"),
      c("new", "finding", "high", "HIGH"),
    ]);
    expect(sorted.map((x) => x.label)).toEqual([
      "crit",
      "high",
      "unrated",
      "info",
      "a.example.com",
    ]);
  });

  it("puts a back below every new thing but above gone", () => {
    expect(importance(c("back", "host", "x"))).toBeLessThan(importance(c("new", "tech", "x")));
    expect(importance(c("back", "host", "x"))).toBeGreaterThan(
      importance(c("gone", "finding", "x")),
    );
  });

  it("treats a new web origin and a new host alike, ordered by name", () => {
    expect(importance(c("new", "web", "a"))).toBe(importance(c("new", "host", "a")));
    const sorted = rank([c("new", "host", "b"), c("new", "web", "a")]);
    expect(sorted.map((x) => x.label)).toEqual(["a", "b"]);
  });

  it("does not change the list it is given", () => {
    const list = [c("gone", "host", "g"), c("new", "finding", "f")];
    rank(list);
    expect(list[0].label).toBe("g");
  });

  it("names a change in a few words", () => {
    expect(describeChange(c("new", "finding", "f", "HIGH"))).toBe("new high finding");
    expect(describeChange(c("gone", "port", "p"))).toBe("gone port");
    expect(describeChange(c("new", "web", "w"))).toBe("new web origin");
  });
});

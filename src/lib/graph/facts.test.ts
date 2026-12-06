import { describe, expect, it } from "vitest";
import { splitFacts } from "@/lib/graph/facts";
import type { GraphNode } from "@/lib/graph/types";

const port = (facts: GraphNode["facts"]): GraphNode => ({
  id: "port:www.example.com:3000",
  label: "3000/tcp",
  kind: "port",
  zone: "In scope",
  role: "Open port",
  summary: "www.example.com:3000 was open.",
  facts,
  tags: [],
});

describe("what a node's details list", () => {
  it("leaves out what the heading says and keeps the scanner's fields apart", () => {
    const r = splitFacts(
      port([
        { k: "Type", v: "OPEN_TCP_PORT" },
        { k: "Module", v: "portscan" },
        { k: "Host", v: "www.example.com" },
        { k: "Port", v: "3000" },
        { k: "Context", v: "www.example.com:3000 was open." },
        { k: "Severity", v: "HIGH" },
      ]),
    );
    expect(r.main).toEqual([{ k: "Severity", v: "HIGH" }]);
    expect(r.raw.map((f) => f.k)).toEqual(["Type", "Module"]);
  });

  it("matches short values as whole words only", () => {
    const node = { ...port([{ k: "Port", v: "22" }]), summary: "Seen in 2026." };
    expect(splitFacts(node).main).toEqual([{ k: "Port", v: "22" }]);
  });

  it("counts a name shown beside the heading as said", () => {
    const r = splitFacts(port([{ k: "Names", v: "Jump box" }]), ["Jump box"]);
    expect(r.main).toEqual([]);
  });
});

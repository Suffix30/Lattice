import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import { copyAs, copyCaption } from "@/lib/graph/copyas";
import type { GraphData } from "@/lib/graph/types";
import type { GeoHost } from "@/lib/geo/types";

function graphOf(text: string): GraphData {
  const r = parseBbot(text);
  if (!r.ok) throw new Error(r.error);
  return r.graph;
}

const graph = graphOf(
  [
    "www.example.com",
    "dev.example.com",
    "192.0.2.10:443",
    "192.0.2.10:22",
    "192.0.2.11",
    "https://shop.example.com/",
    "https://dev.example.com:8443/",
  ].join("\n"),
);

describe("Copy as", () => {
  it("lists hosts, addresses, pairs and URLs", () => {
    expect(copyAs("hosts", graph, [], {}).text.split("\n")).toEqual(
      expect.arrayContaining(["www.example.com", "192.0.2.10", "192.0.2.11"]),
    );
    expect(copyAs("ips", graph, [], {}).text).toBe("192.0.2.10\n192.0.2.11");
    expect(copyAs("hostports", graph, [], {}).text).toBe("192.0.2.10:22\n192.0.2.10:443");
    expect(copyAs("urls", graph, [], {}).text).toBe(
      "https://dev.example.com:8443\nhttps://shop.example.com",
    );
  });

  it("leaves out-of-scope hosts out, and counts them", () => {
    const scope = { "dev.example.com": "out", "192.0.2.11": "out" } as const;
    const hosts = copyAs("hosts", graph, [], { ...scope });
    expect(hosts.text).not.toMatch(/dev\.example\.com|192\.0\.2\.11/);
    expect(hosts.outOfScope).toBe(2);
    expect(copyAs("urls", graph, [], { ...scope })).toMatchObject({ outOfScope: 1, count: 1 });
    expect(copyCaption("hosts", hosts, false)).toMatch(/2 out of scope left out/);
  });

  it("can include them when asked", () => {
    const r = copyAs("hosts", graph, [], { "dev.example.com": "out" }, true);
    expect(r.text).toMatch(/dev\.example\.com/);
    expect(r.outOfScope).toBe(0);
  });

  it("builds an nmap command from the hosts and the ports found", () => {
    const r = copyAs("nmap", graph, [], { "192.0.2.11": "out" });
    expect(r.text.startsWith("nmap -sV -Pn -p 22,443 -- ")).toBe(true);
    expect(r.text).not.toContain("192.0.2.11");
    expect(r.count).toBe(3);
  });

  it("reads a long list from the command's input instead of one long line of arguments", () => {
    const many = graphOf(Array.from({ length: 50 }, (_, i) => `h${i}.example.com`).join("\n"));
    const r = copyAs("nmap", many, [], {});
    expect(r.text).toMatch(/^printf '%s\\n' .* \| nmap -sV -Pn --top-ports 200 -iL -$/);
    expect(r.count).toBe(50);
  });

  it("never copies a name that could run something when pasted", () => {
    const bad = {
      ...graph,
      nodes: [
        ...graph.nodes,
        { ...graph.nodes[0], id: "dns:$(reboot).example.com", label: "x", kind: "host" as const },
        { ...graph.nodes[0], id: "dns:a;b.example.com", label: "y", kind: "host" as const },
      ],
    };
    const r = copyAs("hosts", bad, [], {});
    expect(r.text).not.toMatch(/[$;(]/);
    expect(r.unsafe).toBe(2);
  });

  it("includes located hosts, but not your own connection", () => {
    const geo = [
      { ip: "198.51.100.5", ports: [80], label: "198.51.100.5" },
      { ip: "203.0.113.9", ports: [], label: "me", lookup: true },
    ] as unknown as GeoHost[];
    const r = copyAs("ips", graph, geo, {});
    expect(r.text).toContain("198.51.100.5");
    expect(r.text).not.toContain("203.0.113.9");
  });

  it("copies nothing from an empty map", () => {
    expect(copyAs("nmap", { title: "", kicker: "", nodes: [], links: [] }, [], {})).toMatchObject({
      text: "",
      count: 0,
    });
  });
});

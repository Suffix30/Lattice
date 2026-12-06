import { describe, expect, it } from "vitest";
import {
  freshNames,
  freshScore,
  listedIn,
  readLists,
  sharedAddress,
  wildcardTest,
  type FreshSignals,
} from "@/lib/graph/freshness";
import type { GraphData } from "@/lib/graph/types";

const DAY = 24 * 3600_000;
const NOW = Date.UTC(2026, 5, 1);

const node = (name: string, addrs?: string, tags: string[] = []) => ({
  id: `dns:${name}`,
  label: name,
  tags,
  facts: addrs ? [{ k: "Addresses", v: addrs }] : [],
});
const graph = (...nodes: ReturnType<typeof node>[]) =>
  ({
    nodes: [...nodes, { id: "ip:8.8.8.8", label: "8.8.8.8", facts: [] }],
    links: [],
  }) as unknown as GraphData;

describe("freshNames", () => {
  it("keeps public names with their public addresses, and leaves internal and affiliate ones out", () => {
    const names = freshNames(
      graph(
        node("www.northwind.example", "8.8.8.8, 10.0.0.5, 8.8.8.8"),
        node("new.northwind.example"),
        node("intranet.northwind.example", "10.0.0.7"),
        node("printer.local"),
        node("localhost"),
        node("_wildcard.northwind.example", "8.8.8.8"),
        node("_dmarc.northwind.example"),
        node("ns1.dnshost.example", "1.1.1.1", ["affiliate"]),
        node("mail.northwind.example", "1.1.1.1", ["affiliate", "in-scope"]),
      ),
    );
    expect(names).toEqual([
      { name: "mail.northwind.example", nodeId: "dns:mail.northwind.example", ips: ["1.1.1.1"] },
      { name: "new.northwind.example", nodeId: "dns:new.northwind.example", ips: [] },
      { name: "www.northwind.example", nodeId: "dns:www.northwind.example", ips: ["8.8.8.8"] },
    ]);
  });
});

describe("the public program lists", () => {
  it("reads a wildcard as a name pattern, and refuses ones too loose to mean anything", () => {
    const sub = wildcardTest("*.northwind.example")!;
    expect(sub("api.northwind.example")).toBe(true);
    expect(sub("a.b.northwind.example")).toBe(true);
    expect(sub("northwind.example")).toBe(true);
    expect(sub("northwind.example.evil.example")).toBe(false);
    const prod = wildcardTest("*-prod.northwind.example")!;
    expect(prod("api-prod.northwind.example")).toBe(true);
    expect(prod("api.northwind.example")).toBe(false);
    expect(wildcardTest("*.com")).toBeNull();
    expect(wildcardTest("*")).toBeNull();
    expect(wildcardTest("www.northwind.example")).toBeNull();
    expect(wildcardTest("*.north(wind).example")).toBeNull();
  });

  it("says whether a name is listed by name, under a wildcard, or not at all", () => {
    const lists = readLists(
      "www.northwind.example\nAPI.Northwind.Example.\n*.bad\n\n",
      "*.contoso.example\n*\n",
    );
    expect(listedIn("www.northwind.example", lists)).toBe("name");
    expect(listedIn("api.northwind.example", lists)).toBe("name");
    expect(listedIn("shop.contoso.example", lists)).toBe("wildcard");
    expect(listedIn("dev.northwind.example", lists)).toBe("none");
  });
});

describe("freshScore", () => {
  it("calls a name nobody has seen fresh", () => {
    const s = freshScore(
      {
        firstCert: "none",
        firstArchived: "none",
        shodan: { name: false, address: false, vulns: 0 },
        listed: "none",
      },
      NOW,
    );
    expect(s).toMatchObject({ risk: 0, level: "low", partial: false });
    expect(s.reasons).toEqual([
      "In no public bounty program's list",
      "No certificate names it, so certificate watchers haven't seen it",
      "Never archived",
      "Not in Shodan",
    ]);
  });

  it("calls a long-known, listed, indexed name picked over", () => {
    const s = freshScore(
      {
        firstCert: NOW - 5 * 365 * DAY,
        firstArchived: NOW - 8 * 365 * DAY,
        shodan: { name: true, address: true, vulns: 2 },
        listed: "name",
      },
      NOW,
    );
    expect(s).toMatchObject({ risk: 100, level: "high" });
    expect(s.reasons).toContain("First certificate 5 years ago");
    expect(s.reasons).toContain("Shodan lists 2 CVEs for it");
  });

  it("weighs a new certificate lightly and leaves out a source that didn't answer", () => {
    const signals: FreshSignals = {
      firstCert: NOW - 10 * DAY,
      firstArchived: null,
      shodan: null,
      listed: "wildcard",
    };
    const s = freshScore(signals, NOW);
    expect(s).toMatchObject({ risk: 15, level: "low", partial: true });
    expect(s.reasons).toEqual([
      "Under a public bounty program's wildcard",
      "First certificate 10 days ago",
    ]);
    expect(freshScore({ ...signals, firstArchived: NOW - 100 * DAY }, NOW).risk).toBe(25);
    const floor = freshScore(
      { ...signals, firstCert: NOW - 400 * DAY, certCurrentOnly: true },
      NOW,
    );
    expect(floor.partial).toBe(true);
    expect(floor.reasons).toContain(
      "Oldest current certificate 13 months ago (older ones not checked)",
    );
    expect(freshScore({ ...signals, firstCert: NOW - 400 * DAY }, NOW)).toMatchObject({
      risk: 35,
      level: "medium",
    });
  });
});

describe("sharedAddress", () => {
  it("knows a CDN's address, where Shodan's record isn't about the name", () => {
    expect(sharedAddress("104.16.0.1")).toBe(true);
    expect(sharedAddress("8.8.8.8")).toBe(false);
  });
});

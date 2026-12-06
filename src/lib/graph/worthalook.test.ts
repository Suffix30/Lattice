import { describe, expect, it } from "vitest";
import type { MapHost } from "@/lib/graph/hosttable";
import { countPorts, reasonsFor, scoreOf } from "@/lib/graph/worthalook";

const host = (address: string, extra: Partial<MapHost> = {}): MapHost => ({
  id: `ip:${address}`,
  address,
  isIp: true,
  label: address,
  names: [],
  ports: [],
  services: {},
  web: [],
  titles: [],
  findings: [],
  where: "",
  ...extra,
});

const rules = (h: MapHost, ctx = {}) => reasonsFor(h, ctx).map((r) => r.rule);

describe("worth a look", () => {
  it("flags remote access, databases and file sharing on a public address only", () => {
    expect(rules(host("198.51.100.7", { ports: [3389, 6379, 445] }))).toEqual([
      "database",
      "remote",
      "sharing",
    ]);
    expect(rules(host("192.168.1.20", { ports: [3389, 6379, 445] }))).toEqual([]);
  });

  it("puts high findings and known CVEs first", () => {
    const h = host("198.51.100.7", {
      ports: [22],
      findings: [{ id: "f", title: "x", severity: "HIGH", detail: "" }],
    });
    const r = reasonsFor(h, { vulns: { "198.51.100.7": ["CVE-2024-0001"] } });
    expect(r.map((x) => x.rule)).toEqual(["finding-high", "cve"]);
    expect(r[1].text).toBe("1 known CVE");
  });

  it("spots login pages, odd web ports and management interfaces", () => {
    const h = host("10.0.0.5", {
      ports: [8291, 8443],
      web: ["https://10.0.0.5:8443"],
      services: { 8443: "https" },
      titles: ["Router Login"],
    });
    expect(rules(h)).toEqual(["login", "management", "odd-web"]);
    expect(reasonsFor(h).find((r) => r.rule === "odd-web")?.text).toBe(
      "Web server on an unusual port: 8443",
    );
  });

  it("says what is new and what stands out", () => {
    const hosts = ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5"].map((a, i) =>
      host(a, { ports: i === 0 ? [22, 9999] : [22] }),
    );
    const ctx = {
      fresh: new Set(["192.0.2.1"]),
      changed: new Set(["192.0.2.2"]),
      portCounts: countPorts(hosts),
      hostCount: hosts.length,
    };
    expect(rules(hosts[0], ctx)).toEqual(["new", "rare"]);
    expect(rules(hosts[1], ctx)).toEqual(["changed"]);
    expect(rules(hosts[2], ctx)).toEqual([]);
    expect(scoreOf(reasonsFor(hosts[0], ctx))).toBe(90);
  });

  it("treats a name that resolves only to private addresses as private", () => {
    expect(rules(host("db.example", { isIp: false, names: ["10.0.0.9"], ports: [5432] }))).toEqual(
      [],
    );
    expect(rules(host("db.example", { isIp: false, names: [], ports: [5432] }))).toEqual([
      "database",
    ]);
  });
});

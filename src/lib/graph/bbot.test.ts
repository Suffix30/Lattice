import { describe, expect, it } from "vitest";
import { BbotFeed, bbotLineDrawn, parseBbot } from "@/lib/graph/bbot";
import { dns, finding, ip, port, run, scan } from "@/test/bbot-fixtures";

describe("parseBbot", () => {
  it("draws hosts and ports, with a host per DNS name keyed by the name", () => {
    const result = parseBbot(
      run([dns("www.example.com"), ip("192.0.2.10"), port("www.example.com", 443)]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.graph.nodes.map((n) => n.id);
    expect(ids).toContain("dns:www.example.com");
    expect(ids).toContain("ip:192.0.2.10");
    expect(ids).toContain("port:www.example.com:443/tcp");
  });

  it("reads the run's own scan event for what was scanned and whether it finished", () => {
    const done = parseBbot(run([dns("a.example.com")], { id: "SCAN:one" }));
    const open = parseBbot(run([dns("a.example.com")], { id: "SCAN:one", status: null }));
    if (!done.ok || !open.ok) throw new Error("expected both to parse");
    expect(done.scan).toMatchObject({ subject: "example.com", run: "SCAN:one", finished: true });
    expect(open.scan?.finished).toBe(false);
  });

  it("drops scan-status events from the drawing", () => {
    const result = parseBbot(run([dns("a.example.com")]));
    if (!result.ok) throw new Error("expected ok");
    expect(result.graph.nodes.every((n) => n.kind !== "net")).toBe(true);
    expect(result.graph.nodes).toHaveLength(1);
  });

  it("refuses text with no events", () => {
    expect(parseBbot("not json").ok).toBe(false);
  });

  it("draws a VULNERABILITY as a finding with its severity, like a FINDING", () => {
    const result = parseBbot(
      run([
        dns("shop.example.com"),
        finding("shop.example.com", "Exposed admin panel", { vuln: true, severity: "CRITICAL" }),
        finding("far.example.com", "Default credentials", {
          vuln: true,
          severity: "HIGH",
          distance: 3,
        }),
        finding("shop.example.com", "Directory listing"),
      ]),
    );
    if (!result.ok) throw new Error("expected ok");
    const findings = result.graph.nodes.filter((n) => n.kind === "finding");
    expect(findings.map((n) => n.label).sort()).toEqual([
      "Default credentials",
      "Directory listing",
      "Exposed admin panel",
    ]);
    const vuln = findings.find((n) => n.label === "Exposed admin panel")!;
    expect(vuln.role).toBe("CRITICAL");
    expect(vuln.summary).toBe("Exposed admin panel");
    expect(vuln.facts).toContainEqual({ k: "Severity", v: "CRITICAL" });
  });
});

describe("BbotFeed", () => {
  it("waits for a line still being written", () => {
    const feed = new BbotFeed();
    const line = JSON.stringify(dns("a.example.com"));
    expect(feed.push(line.slice(0, 20))).toBe(0);
    expect(feed.push(line.slice(20) + "\n")).toBe(1);
  });
});

describe("bbotLineDrawn", () => {
  it("skips status and HTTP lines without parsing them", () => {
    expect(bbotLineDrawn(JSON.stringify(scan("FINISHED")))).toBe(false);
    expect(bbotLineDrawn(JSON.stringify({ type: "HTTP_RESPONSE", data: {} }))).toBe(false);
    expect(bbotLineDrawn(JSON.stringify(dns("a.example.com")))).toBe(true);
  });
});

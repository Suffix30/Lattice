import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseNmap, readNmapXml } from "@/lib/graph/nmap";
import { nmapFacts } from "@/lib/monitor/nmapfacts";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("nmap XML, read the same in the browser and on the server", () => {
  it("draws a good run with no browser", () => {
    const res = parseNmap(fixture("nmap-good.xml"));
    if (!res.ok) throw new Error(res.error);
    expect(res.note).toBe("2 hosts up · 3 open ports");
    expect(res.scan).toMatchObject({ finished: true });
    const ids = res.graph.nodes.map((n) => n.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "ip:192.0.2.10",
        "port:192.0.2.10:22/tcp",
        "port:192.0.2.10:80/tcp",
        "ip:192.0.2.20",
        "port:192.0.2.20:443/tcp",
        "tech:openssh 9.6p1",
      ]),
    );
    expect(ids).not.toContain("ip:192.0.2.30");
    const web = res.graph.nodes.find((n) => n.kind === "web" && n.id.includes("host.example"));
    expect(web?.label).toBe("Welcome & hello <page> AB");
  });

  it("shows the hosts a cut-off run finished, and says it was cut short", () => {
    const res = parseNmap(fixture("nmap-truncated.xml"));
    if (!res.ok) throw new Error(res.error);
    expect(res.note).toMatch(/^1 host up · 2 open ports · run was cut short/);
    expect(res.scan?.finished).toBe(false);
  });

  it("shows a run nmap ended on an error as such", () => {
    const res = parseNmap(fixture("nmap-error.xml"));
    if (!res.ok) throw new Error(res.error);
    expect(res.note).toMatch(/nmap stopped with an error/);
    expect(res.scan?.finished).toBe(false);
  });

  it("refuses malformed XML with one message, naming the line", () => {
    const res = parseNmap(fixture("nmap-malformed.xml"));
    expect(res).toEqual({
      ok: false,
      error: expect.stringMatching(
        /^That nmap XML is malformed \(<\/host> closes <address> \(line 6\)\)\. Export it again with -oX\.$/,
      ),
    });
    expect(readNmapXml(fixture("nmap-malformed.xml"))).toEqual(res);
    expect(parseNmap("<notnmap/>")).toMatchObject({ ok: false, error: /No nmap run/ });
  });
});

describe("nmap run facts for the inventory", () => {
  it("keeps each host up, the name it was asked for, and open ports", () => {
    const res = nmapFacts(fixture("nmap-good.xml"), ["host.example", "192.0.2.20"]);
    if (!res.ok) throw new Error(res.error);
    expect(res.complete).toBe(true);
    expect(res.facts.scan).toMatchObject({
      seeds: ["host.example", "192.0.2.20"],
      status: "FINISHED",
      at: 1767225660000,
    });
    expect([...res.facts.hosts.keys()].sort()).toEqual([
      "dns:host.example",
      "ip:192.0.2.10",
      "ip:192.0.2.20",
    ]);
    expect(res.facts.hosts.get("dns:host.example")?.ips).toEqual(["192.0.2.10"]);
    expect([...res.facts.ports.keys()].sort()).toEqual([
      "port:192.0.2.10:22/tcp",
      "port:192.0.2.10:80/tcp",
      "port:192.0.2.20:443/tcp",
    ]);
  });

  it("never counts a cut-off or failed run as complete", () => {
    const cut = nmapFacts(fixture("nmap-truncated.xml"), []);
    expect(cut).toMatchObject({ ok: true, complete: false, reason: /did not report/ });
    const failed = nmapFacts(fixture("nmap-error.xml"), []);
    expect(failed).toMatchObject({
      ok: true,
      complete: false,
      reason: "nmap stopped with an error: Interface eth9 went away",
    });
    expect(nmapFacts(fixture("nmap-malformed.xml"), [])).toMatchObject({
      ok: false,
      error: /malformed/,
    });
  });
});

describe("nmap script results as findings for the inventory", () => {
  it("keeps scripts that report a problem, and drops the ones that checked and found nothing", () => {
    const res = nmapFacts(fixture("nmap-scripts.xml"), ["192.0.2.10"]);
    if (!res.ok) throw new Error(res.error);
    const found = [...res.facts.extras.entries()].map(([key, f]) => ({ key, ...f }));
    expect(found.map((f) => f.kind)).toEqual(["finding", "finding", "finding"]);
    expect(found.map((f) => f.key).sort()).toEqual([
      "finding:nse:192.0.2.10:22/tcp|ssh-vuln-example",
      "finding:nse:192.0.2.10:80/tcp|http-vuln-cve2017-1001000",
      "finding:nse:192.0.2.10|smb-vuln-example",
    ]);
    // Neither the "NOT VULNERABLE" result nor the script that errored is a finding.
    expect(found.some((f) => /cve2014-3704|vulners/.test(f.key))).toBe(false);
    expect(found.find((f) => f.key.includes("cve2017"))?.detail).toContain("VULNERABLE");
  });
});

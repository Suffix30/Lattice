import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseNmap, readNmapXml } from "@/lib/graph/nmap";
import { nmapFacts } from "@/lib/monitor/nmapfacts";
import { nseFinding } from "@/lib/graph/nsefinding";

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
    expect(found.map((f) => f.kind)).toEqual(["finding", "finding"]);
    expect(found.map((f) => f.key).sort()).toEqual([
      "finding:nse:192.0.2.10:80/tcp|http-vuln-cve2017-1001000",
      "finding:nse:192.0.2.10|smb-vuln-example",
    ]);
    // Not the "NOT VULNERABLE" result, the script that errored, or a vuln script that
    // doesn't say anything is vulnerable.
    expect(found.some((f) => /cve2014-3704|vulners|ssh-vuln/.test(f.key))).toBe(false);
    expect(found.find((f) => f.key.includes("cve2017"))?.detail).toContain("VULNERABLE");
  });

  it("draws the same findings on the map, each with its host and severity", () => {
    const res = parseNmap(fixture("nmap-scripts.xml"));
    if (!res.ok) throw new Error("expected ok");
    const findings = res.graph.nodes.filter((n) => n.kind === "finding");
    expect(findings.map((n) => n.label).sort()).toEqual([
      "http-vuln-cve2017-1001000",
      "smb-vuln-example",
    ]);
    for (const f of findings) {
      expect(f.facts).toContainEqual({ k: "Host", v: "192.0.2.10" });
      expect(f.facts).toContainEqual({ k: "Severity", v: "HIGH" });
      expect(f.role).toBe("Reported vulnerable");
    }
    // The scripts that are not findings stay as facts on their port.
    const port22 = res.graph.nodes.find((n) => n.id.endsWith(":22/tcp"));
    expect(port22?.facts).toContainEqual({ k: "ssh-vuln-example", v: "Something is weak here" });
  });
});

describe("which nmap script results are findings", () => {
  it("reads what the script says, not its name", () => {
    expect(nseFinding("smb-vuln-ms10-054", "false")).toBeNull();
    expect(nseFinding("http-vuln-x", "ERROR: Script execution failed")).toBeNull();
    expect(nseFinding("http-vuln-x", "State: NOT VULNERABLE")).toBeNull();
    expect(nseFinding("http-vuln-x", "")).toBeNull();
    expect(nseFinding("ssl-ccs-injection", "VULNERABLE:\n  State: VULNERABLE")).toEqual({
      severity: "HIGH",
      role: "Reported vulnerable",
    });
    expect(nseFinding("x", "State: LIKELY VULNERABLE")).toEqual({
      severity: "MEDIUM",
      role: "Reported likely vulnerable",
    });
    expect(nseFinding("x", "State: VULNERABLE\n  Risk factor: Low")?.severity).toBe("LOW");
    // One check not vulnerable and another vulnerable is still a finding.
    expect(nseFinding("x", "A: NOT VULNERABLE\nB: State: VULNERABLE")).not.toBeNull();
  });

  it("scores vulners by its highest CVE", () => {
    const out =
      "cpe:/a:example:web:1.0:\n    \tCVE-2021-0001\t9.8\thttps://vulners.example/a\n    \tCVE-2020-0002\t5.0\thttps://vulners.example/b";
    expect(nseFinding("vulners", out)).toEqual({
      severity: "CRITICAL",
      role: "Known CVEs, highest score 9.8",
    });
    expect(
      nseFinding("vulners", "cpe:/a:example:web:1.0:\n    \tCVE-2020-0002\t5.0")?.severity,
    ).toBe("MEDIUM");
    expect(nseFinding("vulners", "No CVEs found")).toBeNull();
  });
});

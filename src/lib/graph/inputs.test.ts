import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BbotFeed, bbotKeepLine, parseBbot, type ParseOk } from "@/lib/graph/bbot";
import { parseScan } from "@/lib/graph/import";
import { parseNmap, readNmapXml } from "@/lib/graph/nmap";
import { cveLine, nseFinding, nseFindingOf } from "@/lib/graph/nsefinding";
import { findingRows, hostRows } from "@/lib/graph/hosttable";
import { readCert } from "@/lib/graph/certs";
import { toolEvents } from "@/lib/graph/toolfeeds";
import { nmapFacts } from "@/lib/monitor/nmapfacts";
import { NMAP_PROFILES } from "@/lib/scan/types";
import type { GraphData } from "@/lib/graph/types";
import type { XmlElement } from "@/lib/graph/xml";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function ok(text: string): ParseOk & { format: string } {
  const res = parseScan(text);
  if (!res.ok) throw new Error(res.error);
  return res;
}

type El = { nodeName: string; childNodes: unknown[] };
/** Every <script> element in a run, in document order. */
function scriptsIn(xml: string): XmlElement[] {
  const run = readNmapXml(xml);
  if (!run.ok) throw new Error(run.error);
  const out: XmlElement[] = [];
  const walk = (el: El) => {
    for (const c of el.childNodes as El[]) {
      if (c.nodeName === "script") out.push(c as XmlElement);
      else if (c.childNodes) walk(c);
    }
  };
  walk(run.run as unknown as El);
  return out;
}

const node = (g: GraphData, id: string) => g.nodes.find((n) => n.id === id);
const fact = (g: GraphData, id: string, k: string) => node(g, id)?.facts.find((f) => f.k === k)?.v;

describe("httpx JSON lines", () => {
  const res = ok(fixture("httpx.jsonl"));

  it("is read as BBOT events, with hosts, ports, sites and software", () => {
    expect(res.format).toBe("bbot");
    const ids = res.graph.nodes.map((n) => n.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "dns:www.host.example",
        "ip:192.0.2.10",
        "port:www.host.example:443/tcp",
        "web:https://www.host.example",
        "web:http://app.host.example:8080",
        "dns:app.host.example",
        "ip:198.51.100.7",
      ]),
    );
    expect(res.graph.nodes.filter((n) => n.kind === "tech").map((n) => n.label)).toEqual(
      expect.arrayContaining(["Nginx", "HSTS", "Apache HTTP Server"]),
    );
    // A failed probe draws nothing.
    expect(ids.some((id) => id.includes("down.host.example"))).toBe(false);
    expect(res.graph.links).toContainEqual(
      expect.objectContaining({
        source: "dns:www.host.example",
        target: "ip:192.0.2.10",
        label: "resolves",
      }),
    );
  });

  it("keeps the page titles, status codes and paths on the site", () => {
    expect(fact(res.graph, "web:https://www.host.example", "Title")).toBe("Example Home");
    expect(fact(res.graph, "web:https://www.host.example", "Other titles")).toBe("Sign in");
    expect(fact(res.graph, "web:https://www.host.example", "Status codes")).toBe("200 (2)");
    expect(fact(res.graph, "web:https://www.host.example", "Paths")).toBe("/, /login");
    expect(fact(res.graph, "web:http://app.host.example:8080", "Title")).toBe("Admin Console");
    expect(fact(res.graph, "web:http://app.host.example:8080", "Status codes")).toBe("403");
  });

  it("feeds the host table's titles, the way the login-page check reads them", () => {
    const rows = hostRows(res.graph);
    const www = rows.find((r) => r.address === "www.host.example");
    expect(www?.titles).toContain("Example Home");
    expect(www?.web).toEqual(["https://www.host.example"]);
  });

  it("reads one record on its own, or a JSON array of records", () => {
    const first = fixture("httpx.jsonl").split("\n")[0];
    expect(ok(first).graph.nodes.some((n) => n.id === "web:https://www.host.example")).toBe(true);
    const array = `[${fixture("httpx.jsonl").trim().split("\n").join(",")}]`;
    expect(ok(array).graph.nodes.length).toBe(res.graph.nodes.length);
  });
});

describe("nuclei JSON lines", () => {
  const res = ok(fixture("nuclei.jsonl"));
  const findings = res.graph.nodes.filter((n) => n.kind === "finding");

  it("turns results into findings with their real severity", () => {
    expect(findings.map((f) => [f.label, f.role]).sort()).toEqual([
      ["Example Panel Detect", "INFO"],
      ["Example Server RCE", "CRITICAL"],
      ["Weak Cipher Suites", "LOW"],
    ]);
    const rce = findings.find((f) => f.label === "Example Server RCE")!;
    expect(rce.facts).toEqual(
      expect.arrayContaining([
        { k: "Severity", v: "CRITICAL" },
        { k: "Host", v: "www.host.example" },
        { k: "CVEs", v: "CVE-2021-0001" },
        { k: "Template", v: "CVE-2021-0001" },
        { k: "Matcher", v: "body" },
      ]),
    );
  });

  it("puts each finding on the host it was found on", () => {
    const rows = findingRows(res.graph);
    const byTitle = Object.fromEntries(rows.map((r) => [r.title, r]));
    expect(byTitle["Example Server RCE"]).toMatchObject({
      severity: "CRITICAL",
      host: "www.host.example",
      hostId: "dns:www.host.example",
    });
    expect(byTitle["Weak Cipher Suites"]).toMatchObject({
      severity: "LOW",
      host: "app.host.example",
      hostId: "dns:app.host.example",
    });
    const host = hostRows(res.graph).find((r) => r.address === "www.host.example");
    expect(host?.findings.map((f) => f.severity)).toEqual(["CRITICAL", "INFO"]);
  });

  it("is not mistaken for BBOT's own events, which also carry a type", () => {
    expect(toolEvents({ type: "DNS_NAME", data: "a.example.com" })).toBeNull();
    expect(
      toolEvents({ url: "http://down.host.example", input: "down.host.example", failed: true }),
    ).toEqual([]);
    expect(toolEvents({ hello: "world" })).toBeNull();
  });
});

describe("naabu JSON lines", () => {
  const res = ok(fixture("naabu.jsonl"));

  it("draws open ports on their addresses, and the name the scan was given for", () => {
    const ids = res.graph.nodes.map((n) => n.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "ip:192.0.2.10",
        "port:192.0.2.10:22/tcp",
        "port:192.0.2.10:443/tcp",
        "dns:www.host.example",
        "ip:198.51.100.7",
        "port:198.51.100.7:8080/tcp",
      ]),
    );
    const row = hostRows(res.graph).find((r) => r.address === "192.0.2.10");
    expect(row?.ports).toEqual([22, 443]);
    expect(row?.names).toEqual(["www.host.example"]);
  });
});

describe("masscan XML", () => {
  it("is read with the nmap reader: hosts with no status are up, repeated hosts are one", () => {
    const res = ok(fixture("masscan.xml"));
    expect(res.format).toBe("nmap");
    expect(res.note).toBe("2 hosts up · 3 open ports");
    expect(res.graph.title).toBe("masscan map");
    expect(
      res.graph.nodes
        .filter((n) => n.kind === "host")
        .map((n) => n.id)
        .sort(),
    ).toEqual(["ip:192.0.2.10", "ip:198.51.100.7"]);
    const rows = hostRows(res.graph);
    expect(rows.find((r) => r.address === "192.0.2.10")?.ports).toEqual([22, 80]);
    expect(fact(res.graph, "port:192.0.2.10:80/tcp", "Banner")).toBe("HTTP/1.1 200 OK");
    expect(rows.find((r) => r.address === "192.0.2.10")?.titles).toEqual(["Example Home"]);
  });

  it("gives the inventory the same hosts and ports", () => {
    const res = nmapFacts(fixture("masscan.xml"), []);
    if (!res.ok) throw new Error(res.error);
    expect([...res.facts.ports.keys()].sort()).toEqual([
      "port:192.0.2.10:22/tcp",
      "port:192.0.2.10:80/tcp",
      "port:198.51.100.7:3389/tcp",
    ]);
  });
});

describe("BBOT web evidence", () => {
  const url = (u: string, tags: string[] = []) =>
    JSON.stringify({ type: "URL", id: `URL:${u}`, data: u, host: "www.host.example", tags });
  const response = (u: string, title: string, code: number) =>
    JSON.stringify({
      type: "HTTP_RESPONSE",
      data: { url: u, title, status_code: code, body: `<html><title>x</title>"title": "fake"` },
      host: "www.host.example",
    });

  const lines = [
    JSON.stringify({ type: "DNS_NAME", id: "D", data: "www.host.example", scope_distance: 0 }),
    url("https://www.host.example/", ["status-200"]),
    url("https://www.host.example/admin", ["status-403"]),
    response("https://www.host.example/", "Welcome", 200),
    response("https://www.host.example/admin", "Forbidden", 403),
  ].join("\n");

  it("keeps titles, status codes and paths when URLs fold into a site", () => {
    const res = parseBbot(lines);
    if (!res.ok) throw new Error(res.error);
    const id = "web:https://www.host.example";
    expect(fact(res.graph, id, "Title")).toBe("Welcome");
    expect(fact(res.graph, id, "Other titles")).toBe("Forbidden");
    expect(fact(res.graph, id, "Status codes")).toBe("200 (1), 403 (1)");
    expect(fact(res.graph, id, "Paths")).toBe("/, /admin");
    expect(hostRows(res.graph).find((r) => r.address === "www.host.example")?.titles).toContain(
      "Welcome",
    );
  });

  it("reads the same from a live feed, one piece at a time", () => {
    const feed = new BbotFeed();
    for (const part of lines.split("\n")) feed.push(`${part}\n`);
    const res = feed.build();
    if (!res.ok) throw new Error(res.error);
    expect(fact(res.graph, "web:https://www.host.example", "Title")).toBe("Welcome");
  });

  it("keeps a small line for an HTTP response in a saved scan, and drops its body", () => {
    const kept = bbotKeepLine(response("https://www.host.example/", "Welcome", 200));
    expect(kept).not.toBeNull();
    expect(JSON.parse(kept!)).toEqual({
      type: "HTTP_RESPONSE",
      data: { url: "https://www.host.example/", title: "Welcome", status_code: 200 },
    });
    expect(kept).not.toContain("fake");
    // Lines that are drawn are kept as they are; the rest of the bulky ones still go.
    expect(bbotKeepLine(url("https://a.example/"))).toBe(url("https://a.example/"));
    expect(bbotKeepLine(JSON.stringify({ type: "WEBSCREENSHOT", data: {} }))).toBeNull();
    expect(
      bbotKeepLine(JSON.stringify({ type: "HTTP_RESPONSE", data: { url: "https://a.example/" } })),
    ).toBeNull();
  });
});

describe("certificates from the ssl-cert script", () => {
  const xml = fixture("nmap-certs.xml");
  const res = parseNmap(xml);
  if (!res.ok) throw new Error(res.error);
  const g = res.graph;

  it("is a profile of its own, with the two scripts", () => {
    expect(NMAP_PROFILES.certs.args.join(" ")).toContain("--script ssl-cert,http-title");
  });

  it("reads the names and expiry from the structured output", () => {
    expect(g.nodes.find((n) => n.id === "port:192.0.2.40:8443/tcp")?.facts).toEqual(
      expect.arrayContaining([
        { k: "Certificate", v: "host.example · issued by host.example" },
        { k: "Names", v: "host.example, www.host.example, mail.host.example, *.dev.host.example" },
        expect.objectContaining({
          k: "Valid until",
          v: expect.stringMatching(/^2024-02-01 · expired \d+ days before this scan$/),
        }),
      ]),
    );
  });

  it("draws each name as a host linked to the address, but never a wildcard", () => {
    for (const name of ["host.example", "www.host.example", "mail.host.example"]) {
      expect(node(g, `dns:${name}`)?.kind).toBe("host");
    }
    expect(g.nodes.some((n) => n.id.includes("*"))).toBe(false);
    expect(g.links).toContainEqual({
      source: "dns:mail.host.example",
      target: "ip:192.0.2.40",
      label: "resolves",
    });
    // The name on the second host is also its own, so it is one node with two addresses.
    expect(g.links).toContainEqual({
      source: "dns:shop.host.example",
      target: "ip:192.0.2.41",
      label: "resolves",
    });
    expect(hostRows(g).find((r) => r.address === "192.0.2.40")?.names).toEqual([
      "host.example",
      "mail.host.example",
      "www.host.example",
    ]);
  });

  it("flags only the expired certificate", () => {
    const flagged = g.nodes.filter((n) => n.kind === "finding");
    expect(flagged.map((f) => f.id)).toEqual(["finding:192.0.2.40:8443/tcp:ssl-cert-expired"]);
    expect(flagged[0]).toMatchObject({ label: "Expired certificate", role: "Expired certificate" });
    expect(flagged[0].facts).toContainEqual({ k: "Severity", v: "MEDIUM" });
    expect(flagged[0].facts).toContainEqual({ k: "Host", v: "192.0.2.40" });
    expect(g.nodes.find((n) => n.id === "port:192.0.2.41:443/tcp")?.facts).toContainEqual(
      expect.objectContaining({ k: "Valid until", v: expect.stringContaining("2036-01-01") }),
    );
  });

  it("is judged at the time of the scan, and the same by the inventory", () => {
    const facts = nmapFacts(xml, []);
    if (!facts.ok) throw new Error(facts.error);
    const found = [...facts.facts.extras].filter(([, f]) => f.kind === "finding");
    expect(found.map(([key]) => key)).toEqual(["finding:nse:192.0.2.40:8443/tcp|ssl-cert-expired"]);
    expect(found[0][1]).toMatchObject({ severity: "MEDIUM" });
  });

  it("reads a certificate from the text when there are no tables", () => {
    const text = xml
      .replace(
        /<table key="subject">[\s\S]*?<\/table>\n<table key="issuer">[\s\S]*?<\/table>\n/,
        "",
      )
      .replace(/<table key="validity">[\s\S]*?<\/table>\n/, "");
    const first = readCert(scriptsIn(text)[0]);
    expect(first).toMatchObject({
      subject: "host.example",
      notAfter: "2024-02-01T00:00:00",
      names: ["host.example", "www.host.example", "mail.host.example"],
      wildcards: ["*.dev.host.example"],
    });
  });
});

describe("structured nmap vulnerability output", () => {
  const res = parseNmap(fixture("nmap-vulners.xml"));
  if (!res.ok) throw new Error(res.error);
  const findings = res.graph.nodes.filter((n) => n.kind === "finding");

  it("reads CVE ids and scores from the vulners tables", () => {
    const f = findings.find((n) => n.label === "vulners")!;
    expect(f.role).toBe("Known CVEs, highest score 9.8");
    expect(f.facts).toEqual(
      expect.arrayContaining([
        { k: "Severity", v: "CRITICAL" },
        { k: "CVEs", v: "CVE-2023-38408 (9.8), CVE-2018-15473 (5.3)" },
        { k: "Highest score", v: "9.8" },
        { k: "Public exploit", v: "listed by the script" },
        { k: "Port", v: "22/tcp" },
      ]),
    );
  });

  it("reads a vulnerability's title, CVE ids and risk from the vulns tables", () => {
    const f = findings.find((n) => n.label === "smb-vuln-ms17-010")!;
    expect(f.role).toBe("Reported vulnerable");
    expect(f.summary).toMatch(/^Remote Code Execution vulnerability in Microsoft SMBv1/);
    expect(f.facts).toEqual(
      expect.arrayContaining([
        { k: "Severity", v: "HIGH" },
        { k: "CVEs", v: "CVE-2017-0143 (9.3)" },
      ]),
    );
  });

  it("does not draw 'not vulnerable' or a plain false as a finding", () => {
    expect(findings.map((n) => n.label).sort()).toEqual(["smb-vuln-ms17-010", "vulners"]);
  });

  it("gives the inventory the same findings with their severity", () => {
    const facts = nmapFacts(fixture("nmap-vulners.xml"), []);
    if (!facts.ok) throw new Error(facts.error);
    const found = [...facts.facts.extras].map(([key, f]) => ({ key, ...f }));
    expect(found.map((f) => [f.key, f.severity]).sort()).toEqual([
      ["finding:nse:192.0.2.50:22/tcp|vulners", "CRITICAL"],
      ["finding:nse:192.0.2.50:445/tcp|smb-vuln-ms17-010", "HIGH"],
    ]);
    expect(found[0].detail).toContain("CVE-2023-38408 (9.8)");
    expect(found[1].detail).toContain("Risk factor: HIGH");
  });

  it("scores by CVSS when a script gives no risk factor, and decides on the state itself", () => {
    const script = (body: string) =>
      scriptsIn(
        `<nmaprun><host><status state="up"/><address addr="192.0.2.1" addrtype="ipv4"/><ports><port protocol="tcp" portid="1"><state state="open"/><script id="x-vuln" output="o">${body}</script></port></ports></host></nmaprun>`,
      )[0];
    const issue = (state: string, extra = "") =>
      `<table key="A"><elem key="title">Thing</elem><elem key="state">${state}</elem>${extra}</table>`;
    expect(
      nseFindingOf(
        script(issue("VULNERABLE", `<table key="scores"><elem key="CVSSv2">5.0</elem></table>`)),
      ),
    ).toMatchObject({
      severity: "MEDIUM",
      title: "Thing",
    });
    expect(nseFindingOf(script(issue("LIKELY VULNERABLE")))).toMatchObject({
      severity: "MEDIUM",
      role: "Reported likely vulnerable",
    });
    expect(nseFindingOf(script(issue("NOT VULNERABLE")))).toBeNull();
    expect(nseFindingOf(script(issue("UNKNOWN (unable to test)")))).toBeNull();
    // Structured data that says nothing recognizable leaves the text to decide.
    expect(nseFindingOf(script(`<elem key="state">open</elem>`))).toBeNull();
  });

  it("keeps the text rules when there are no tables", () => {
    expect(nseFinding("vulners", "CVE-2021-0001\t9.8\turl")).toEqual({
      severity: "CRITICAL",
      role: "Known CVEs, highest score 9.8",
    });
    expect(cveLine([{ id: "CVE-1", score: 9 }, { id: "CVE-2" }], 1)).toBe("CVE-1 (9) and 1 more");
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseNmap } from "@/lib/graph/nmap";
import type { GeoHost } from "@/lib/geo/types";
import { buildReportHtml, reportFileName, REPORT_CSP } from "@/lib/report";

const xml = readFileSync(new URL("./graph/fixtures/nmap-scripts.xml", import.meta.url), "utf8");

function graph() {
  const res = parseNmap(xml);
  if (!res.ok) throw new Error("expected ok");
  return res.graph;
}

const geoHost = (ip: string, extra: Partial<GeoHost> = {}): GeoHost => ({
  id: `geo:${ip}`,
  ip,
  lat: 0,
  lon: 0,
  label: ip,
  ports: [],
  ...extra,
});

const build = (opts: Partial<Parameters<typeof buildReportHtml>[0]> = {}) =>
  buildReportHtml({ title: "Test", graph: graph(), geo: [], enrichment: {}, labels: {}, ...opts });

describe("the report", () => {
  it("lists scanned hosts and their findings with host and severity", () => {
    const html = build();
    expect(html).toContain("192.0.2.10");
    expect(html).toContain("http-vuln-cve2017-1001000");
    expect(html).toMatch(/class="sev HIGH">HIGH<\/td><td class="mono">192\.0\.2\.10/);
    expect(html).not.toContain("<th>Scope</th>");
  });

  it("leaves out your own connection and addresses you looked up", () => {
    const html = build({
      geo: [
        geoHost("198.51.100.7", { id: "geo:me", label: "Your connection", lookup: true }),
        geoHost("203.0.113.9", { lookup: true }),
        geoHost("203.0.113.20", { ports: [443] }),
      ],
    });
    expect(html).not.toContain("198.51.100.7");
    expect(html).not.toContain("Your connection");
    expect(html).not.toContain("203.0.113.9");
    expect(html).toContain("203.0.113.20");
  });

  it("leaves out out-of-scope hosts and their findings when they are hidden", () => {
    const html = build({
      geo: [geoHost("203.0.113.20", { ports: [443] })],
      scope: { "192.0.2.10": "out" },
      hideOut: true,
    });
    expect(html).not.toContain("192.0.2.10");
    expect(html).not.toContain("http-vuln-cve2017-1001000");
    expect(html).toContain("203.0.113.20");
    expect(html).toContain("<b>1</b><span>hosts</span>");
    expect(html).toContain("<b>0</b><span>findings</span>");
  });

  it("marks out-of-scope hosts and findings when they are shown", () => {
    const html = build({ scope: { "192.0.2.10": "out" } });
    expect(html).toContain("<th>Scope</th>");
    expect(html).toContain("(out of scope)");
    expect(html).toContain('192.0.2.10</span></td><td class="muted">Out</td>');
  });

  it("is inert: a policy that allows no script, and nothing that runs", () => {
    const html = build({ title: "<script>alert(1)</script>" });
    expect(html).toContain(`http-equiv="Content-Security-Policy" content="${REPORT_CSP}"`);
    expect(REPORT_CSP).toMatch(/^default-src 'none'/);
    expect(REPORT_CSP).not.toMatch(/script-src|unsafe-eval/);
    // The policy comes before anything that could load something.
    expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<style>"));
    expect(html).not.toMatch(/<script|<iframe|<img|<link|<form|javascript:/i);
  });
});

describe("a saved report's file name", () => {
  it("is the title and the day, safe for any file system", () => {
    const day = new Date("2026-03-04T10:00:00Z");
    expect(reportFileName("example.com", day)).toBe("lattice-report-example.com-2026-03-04.html");
    expect(reportFileName("../../etc/passwd: a\\b", day)).toBe(
      "lattice-report-etc-passwd-a-b-2026-03-04.html",
    );
    expect(reportFileName("", day)).toBe("lattice-report-2026-03-04.html");
  });
});

/**
 * Build a self-contained HTML report of the current map — hosts, ports, services, findings,
 * and any exposure (CVE) data that was checked. One file, inline styles, printable to PDF.
 * Everything comes from what's already loaded; nothing is fetched here.
 */
import { own } from "@/lib/dict";
import type { Enrichment } from "@/lib/enrich";
import type { Labels } from "@/lib/graph/labels";
import type { ScopeMap } from "@/lib/graph/scope";
import { findingRows, hostRows, mapHosts, undrawnHosts, type HostRow } from "@/lib/graph/hosttable";
import type { GraphData } from "@/lib/graph/types";
import type { GeoHost } from "@/lib/geo/types";

type ReportHost = {
  address: string;
  name: string;
  where: string;
  ports: number[];
  services: Record<number, string>;
  vulns: string[];
};

type Finding = { severity: string; host: string; address: string; title: string; detail: string };

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function findingsOf(graph: GraphData, rows: HostRow[]): Finding[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return findingRows(graph, rows).map((f) => {
    const owner = f.hostId ? byId.get(f.hostId) : undefined;
    return {
      severity: f.severity,
      host: f.host,
      // A finding's host is "name (address)" for nmap and the name or address for BBOT.
      address: owner?.address ?? f.host.match(/\(([^)]+)\)$/)?.[1] ?? f.host,
      title: f.title,
      detail: f.detail,
    };
  });
}

/** The host table (see hosttable.ts), with names and CVEs, most CVEs first. */
function collectHosts(
  graph: GraphData,
  geo: GeoHost[],
  enrichment: Record<string, Enrichment>,
  labels: Labels,
  rows: HostRow[],
): ReportHost[] {
  return mapHosts(graph, geo, rows)
    .map((h) => ({
      address: h.address,
      name: own(labels, h.address) ?? (h.label !== h.address ? h.label : ""),
      where: h.where,
      ports: h.ports,
      services: h.services,
      vulns: own(enrichment, h.address)?.vulns ?? [],
    }))
    .sort((a, b) => b.vulns.length - a.vulns.length);
}

/**
 * The report is a page of text and a stylesheet and does nothing else, so it says so: no script,
 * frame, form, image, font or connection can run in it, whatever a scan put in a host name. A
 * report opened from Lattice shares its address, so this is what keeps it from reaching the
 * launch key or the browser storage.
 */
export const REPORT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** A file name for a saved report: the title and the day, with nothing a file system dislikes. */
export function reportFileName(title: string, when = new Date()): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
  const day = when.toISOString().slice(0, 10);
  return `lattice-report${slug ? `-${slug}` : ""}-${day}.html`;
}

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#05080c;color:#e7f4f2;font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;padding:32px}
.wrap{max-width:900px;margin:0 auto}
h1{font-size:28px;margin:0 0 2px}
h2{font-size:18px;margin:28px 0 8px;border-bottom:1px solid #1a3334;padding-bottom:6px}
.meta{color:#7f9c98;margin:0 0 20px}
.cards{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 8px}
.card{border:1px solid #1a3334;border-radius:10px;padding:10px 14px;min-width:120px}
.card b{display:block;font-size:22px}
.card span{color:#7f9c98;font-size:13px}
table{width:100%;border-collapse:collapse;margin:6px 0 4px;font-size:14px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #132026;vertical-align:top}
th{color:#7f9c98;font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
td.mono,.mono{font-family:ui-monospace,Menlo,Consolas,monospace}
.sev{font-weight:600}
.CRITICAL,.HIGH{color:#ff5a6a}.MEDIUM{color:#ffb703}.LOW,.INFO{color:#35d0c4}
.cve{color:#ff5a6a}
.muted{color:#7f9c98}
footer{margin-top:28px;color:#7f9c98;font-size:12px;border-top:1px solid #1a3334;padding-top:12px}
a{color:#3ce8dc}
@media print{body{background:#fff;color:#111;padding:0}h2{border-color:#ccc}th,td{border-color:#eee}.card{border-color:#ccc}.CRITICAL,.HIGH,.cve{color:#c01622}.MEDIUM{color:#9a6b00}.LOW,.INFO{color:#0a7d74}.muted,.meta,.card span,th{color:#555}a{color:#0a58ca}}
`;

export function buildReportHtml(opts: {
  title: string;
  graph: GraphData;
  geo: GeoHost[];
  enrichment: Record<string, Enrichment>;
  labels: Labels;
  /** In/out-of-scope marks. Out-of-scope hosts are left out when `hideOut`, else marked. */
  scope?: ScopeMap;
  hideOut?: boolean;
}): string {
  const { title, graph, geo, enrichment, labels } = opts;
  const scope = opts.scope ?? {};
  const isOut = (address: string) => own(scope, address) === "out";
  const findingOut = (f: Finding) => isOut(f.address) || isOut(f.host);
  const marked = !opts.hideOut && Object.values(scope).includes("out");
  const rows = hostRows(graph);
  const hosts = collectHosts(graph, geo, enrichment, labels, rows).filter(
    (h) => !(opts.hideOut && isOut(h.address)),
  );
  const findings = findingsOf(graph, rows).filter((f) => !(opts.hideOut && findingOut(f)));
  const portCount = hosts.reduce((n, h) => n + h.ports.length, 0);
  const vulnHosts = hosts.filter((h) => h.vulns.length > 0);
  const when = new Date().toLocaleString();
  const undrawn = undrawnHosts(graph);
  const undrawnNote = undrawn
    ? `<p class="muted">${undrawn} ${undrawn === 1 ? "host is" : "hosts are"} in this report but did not fit on the map.</p>`
    : "";

  const card = (n: number, label: string) =>
    `<div class="card"><b>${n}</b><span>${label}</span></div>`;

  const findingsTable = findings.length
    ? `<h2>Findings</h2><table><thead><tr><th>Severity</th><th>Host</th><th>Finding</th><th>Detail</th></tr></thead><tbody>${findings
        .map(
          (f) =>
            `<tr><td class="sev ${esc(f.severity)}">${esc(f.severity)}</td><td class="mono">${esc(f.host)}${marked && findingOut(f) ? ` <span class="muted">(out of scope)</span>` : ""}</td><td>${esc(f.title)}</td><td class="muted">${esc(f.detail)}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : "";

  const hostRow = (h: ReportHost) => {
    const label = h.name
      ? `${esc(h.name)} <span class="muted mono">${esc(h.address)}</span>`
      : `<span class="mono">${esc(h.address)}</span>`;
    const services = Object.entries(h.services)
      .map(([p, s]) => `${p} ${esc(s)}`)
      .join(", ");
    const cves = h.vulns.length
      ? `<span class="cve">${h.vulns.length}</span> <span class="muted">${h.vulns.slice(0, 8).map(esc).join(", ")}${h.vulns.length > 8 ? "…" : ""}</span>`
      : `<span class="muted">—</span>`;
    const scopeCell = marked
      ? `<td class="muted">${isOut(h.address) ? "Out" : own(scope, h.address) === "in" ? "In" : "—"}</td>`
      : "";
    return `<tr><td>${label}</td>${scopeCell}<td class="muted">${esc(h.where) || "—"}</td><td class="mono">${h.ports.join(", ") || "—"}</td><td class="muted">${services || "—"}</td><td>${cves}</td></tr>`;
  };

  const hostsTable = hosts.length
    ? `<h2>Hosts</h2><table><thead><tr><th>Host</th>${marked ? "<th>Scope</th>" : ""}<th>Location</th><th>Ports</th><th>Services</th><th>Known CVEs</th></tr></thead><tbody>${hosts
        .map(hostRow)
        .join("")}</tbody></table>`
    : `<p class="muted">No hosts to report.</p>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Lattice report — ${esc(title)}</title><style>${STYLE}</style></head><body><div class="wrap">
<h1>${esc(title)}</h1>
<p class="meta">Scan report · generated ${esc(when)}</p>
<div class="cards">${card(hosts.length, "hosts")}${card(portCount, "open ports")}${card(findings.length, "findings")}${card(vulnHosts.length, "with known CVEs")}</div>
${undrawnNote}
${findingsTable}
${hostsTable}
<footer>Generated with Lattice. Host and port data from your own scans and imports; CVE data from Shodan InternetDB. Locations are approximate.</footer>
</div></body></html>`;
}

/**
 * Services and findings as CSV and JSON for a spreadsheet or a ticket, and one finding as
 * Markdown for a report. Built from the host table (hosttable.ts), so they list what the Table
 * view lists. Hosts marked out of scope are left out unless asked for, as in Copy as.
 *
 * Scan text is somebody else's text. Every value is cleaned first (text.ts), a CSV cell that
 * a spreadsheet would run as a formula gets a leading apostrophe, and Markdown is escaped so a
 * finding cannot add links, headings or HTML of its own. Everything here is a pure function:
 * nothing is sent anywhere.
 */
import { own } from "@/lib/dict";
import type { HostFinding, HostRow } from "@/lib/graph/hosttable";
import type { ScopeMap } from "@/lib/graph/scope";
import { cleanScanText } from "@/lib/text";

export type ExportScope = "in" | "out" | "unlisted";

/** One open port, as a row. `service` is what the scan said runs there: product and version. */
export type ServiceRecord = {
  host: string;
  address: string;
  names: string[];
  port: number;
  /** tcp or udp where the scan said, else empty. */
  protocol: string;
  service: string;
  scope: ExportScope;
};

export type FindingRecord = {
  host: string;
  address: string;
  title: string;
  severity: string;
  detail: string;
  cves: string[];
  /** The web address or port the scanner put it on, when it said. */
  location: string;
  scope: ExportScope;
};

export type ExportResult<T> = {
  records: T[];
  /** Rows left out because their host is marked out of scope. */
  outOfScope: number;
};

/** A port of a host: one row of the Services table. */
export type ServiceItem = { host: HostRow; port: number };
/** A finding of a host: one row of the Findings table. */
export type FindingItem = { host: HostRow; finding: HostFinding };

export function serviceItems(hosts: HostRow[]): ServiceItem[] {
  return hosts.flatMap((host) => host.ports.map((port) => ({ host, port })));
}

export function findingItems(hosts: HostRow[]): FindingItem[] {
  return hosts.flatMap((host) => host.findings.map((finding) => ({ host, finding })));
}

/** A host's scope, looked up the way Copy as does: by its address as it is, or in lower case. */
function scopeOf(scope: ScopeMap, address: string): ExportScope {
  return own(scope, address) ?? own(scope, address.toLowerCase()) ?? "unlisted";
}

/** What a table keyed by port number holds for it (never something inherited). */
function atPort(table: Record<number, string> | undefined, port: number): string {
  return table && Object.hasOwn(table, port) ? table[port] : "";
}

const line = (value: string) => cleanScanText(value);
const CVE_ID = /\bCVE-\d{4}-\d{4,}\b/gi;

/** CVE ids the scanner listed, plus any the title or detail names; upper case, once each. */
function cvesOfFinding(f: HostFinding): string[] {
  const named = Array.from(`${f.title} ${f.detail}`.matchAll(CVE_ID), (m) => m[0]);
  const found = [...(f.cves ?? []), ...named];
  return [...new Set(found.map((c) => c.toUpperCase()))];
}

/** The rows of the Services export, with out-of-scope hosts left out unless asked for. */
export function serviceRecords(
  items: ServiceItem[],
  scope: ScopeMap,
  includeOut = false,
): ExportResult<ServiceRecord> {
  const records: ServiceRecord[] = [];
  let outOfScope = 0;
  for (const { host, port } of items) {
    const state = scopeOf(scope, host.address);
    if (state === "out" && !includeOut) {
      outOfScope += 1;
      continue;
    }
    records.push({
      host: line(host.label || host.address),
      address: line(host.address),
      names: host.names.map(line),
      port,
      protocol: line(atPort(host.protocols, port)),
      service: line(atPort(host.services, port)),
      scope: state,
    });
  }
  return { records, outOfScope };
}

/** The rows of the Findings export, with out-of-scope hosts left out unless asked for. */
export function findingRecords(
  items: FindingItem[],
  scope: ScopeMap,
  includeOut = false,
): ExportResult<FindingRecord> {
  const records: FindingRecord[] = [];
  let outOfScope = 0;
  for (const { host, finding: f } of items) {
    const state = scopeOf(scope, host.address);
    if (state === "out" && !includeOut) {
      outOfScope += 1;
      continue;
    }
    records.push({
      host: line(host.label || host.address),
      address: line(host.address),
      title: line(f.title),
      severity: line(f.severity),
      detail: cleanScanText(f.detail, true),
      cves: cvesOfFinding(f),
      location: line(f.url || f.port || ""),
      scope: state,
    });
  }
  return { records, outOfScope };
}

// CSV ----------------------------------------------------------------------------------------

/** What a spreadsheet would read as a formula when a cell starts with it. */
const FORMULA_START = /^[=+\-@\t\r]/;
/** What makes a cell need quotes (RFC 4180). */
const NEEDS_QUOTES = /[",\r\n]/;

/** One CSV cell: formulas neutralised with a leading apostrophe, then quoted if need be. */
export function csvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** UTF-8 byte order mark, so Excel reads the file as UTF-8. */
export const CSV_BOM = "\uFEFF";

/**
 * Rows as CSV text: a header row, CRLF line ends (one after the last row too) and a byte
 * order mark. Every cell, headers included, goes through `csvCell`.
 */
export function toCsv(header: string[], rows: Array<Array<string | number | null | undefined>>) {
  const lines = [header, ...rows].map((cells) => cells.map(csvCell).join(","));
  return `${CSV_BOM}${lines.join("\r\n")}\r\n`;
}

export function servicesCsv(records: ServiceRecord[]): string {
  return toCsv(
    ["host", "address", "names", "port", "protocol", "service", "scope"],
    records.map((r) => [
      r.host,
      r.address,
      r.names.join("; "),
      r.port,
      r.protocol,
      r.service,
      r.scope,
    ]),
  );
}

export function findingsCsv(records: FindingRecord[]): string {
  return toCsv(
    ["host", "address", "title", "severity", "detail", "cves", "location", "scope"],
    records.map((r) => [
      r.host,
      r.address,
      r.title,
      r.severity,
      r.detail,
      r.cves.join("; "),
      r.location,
      r.scope,
    ]),
  );
}

// JSON ---------------------------------------------------------------------------------------

/** The records as JSON text: a plain array of plain objects, two-space indented. */
export function toJson(records: Array<ServiceRecord | FindingRecord>): string {
  return `${JSON.stringify(records, null, 2)}\n`;
}

// Markdown -----------------------------------------------------------------------------------

/** Characters that mean something to Markdown anywhere in a line. */
const MD_SPECIAL = /[\\`*_[\]<>|~&]/g;
/** Characters that make a line a heading, list, quote, rule or numbered item when they start it. */
const MD_LINE_START = /^(\s*)([#>+=-]|\d+[.)])/;

/** Text from a scan, escaped so Markdown shows it as it is. */
function mdText(value: string): string {
  return value
    .split("\n")
    .map((l) => l.replace(MD_SPECIAL, "\\$&").replace(MD_LINE_START, "$1\\$2"))
    .join("\n");
}

/** Text in a code span: no escaping needed, and a backtick in it cannot close the span. */
function mdCode(value: string): string {
  const flat = value.replace(/\s+/g, " ").trim();
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return longest ? `${fence} ${flat} ${fence}` : `${fence}${flat}${fence}`;
}

/**
 * One finding for a report, ready to paste: its title, severity, host, port or web address,
 * the CVE ids and the detail. Nothing the scan said can add a link, heading or HTML.
 */
export function findingMarkdown(host: HostRow, finding: HostFinding): string {
  const [r] = findingRecords([{ host, finding }], {}, true).records;
  const where =
    r.address === r.host ? mdCode(r.address) : `${mdCode(r.host)} (${mdCode(r.address)})`;
  const out = [`### ${mdText(r.title) || "Finding"}`, ""];
  out.push(`- **Severity:** ${r.severity}`);
  out.push(`- **Host:** ${where}`);
  if (finding.url) out.push(`- **URL:** ${mdCode(r.location)}`);
  else if (r.location) out.push(`- **Port:** ${mdCode(r.location)}`);
  if (r.cves.length) out.push(`- **CVE:** ${r.cves.join(", ")}`);
  if (r.detail.trim()) out.push("", mdText(r.detail.trim()));
  return `${out.join("\n")}\n`;
}

// Files --------------------------------------------------------------------------------------

/** `lattice-services-2026-12-05.csv`: what a download is called, by the local date. */
export function exportFilename(
  what: "services" | "findings",
  ext: "csv" | "json",
  when: Date = new Date(),
): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`;
  return `lattice-${what}-${day}.${ext}`;
}

/** "3 out of scope left out", for next to the buttons; empty when nothing was. */
export function exportCaption(outOfScope: number, includeOut: boolean): string {
  if (outOfScope) return `${outOfScope} out of scope left out`;
  return includeOut ? "out-of-scope included" : "";
}

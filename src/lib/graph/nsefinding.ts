/**
 * Whether an nmap script result is a finding, and how serious. One rule for the map, the
 * report and the background monitor.
 *
 * A script is a finding when it says something is vulnerable ("State: VULNERABLE",
 * "LIKELY VULNERABLE"), or, for vulners, when it lists CVEs. "NOT VULNERABLE", an error, or a
 * vuln script that printed "false" or nothing is a result, not a finding.
 *
 * nmap also writes most vulnerability scripts as structured `<table>`/`<elem>` data next to
 * the text. When it is there it is read first, since it names the CVE ids, their scores and
 * the state outright; the text is the fallback for scripts and files that have none.
 */
import { XmlElement } from "@/lib/graph/xml";

export type NseFinding = {
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  role: string;
  /** What the script called the problem, from its structured output. */
  title?: string;
  /** CVE ids it named, highest score first. */
  cves?: Array<{ id: string; score?: number }>;
  /** The highest CVSS score it gave. */
  score?: number;
  /** Some entry says a public exploit exists. */
  exploit?: boolean;
};

/** A script's structured output: an `<elem key>value</elem>` or a `<table key>` of more. */
export type NseNode = { key: string; value?: string; items?: NseNode[] };

/** The structured output under a `<script>` element, or an empty list when it has none. */
export function nseData(script: XmlElement): NseNode[] {
  const read = (el: XmlElement, depth: number): NseNode[] => {
    if (depth > 8) return [];
    const out: NseNode[] = [];
    for (const c of el.childNodes) {
      if (!(c instanceof XmlElement)) continue;
      const key = c.getAttribute("key") ?? "";
      if (c.nodeName === "elem") out.push({ key, value: c.textContent.trim() });
      else if (c.nodeName === "table") out.push({ key, items: read(c, depth + 1) });
    }
    return out;
  };
  return read(script, 0);
}

/** One script element's finding: its id, its text output and its structured output together. */
export function nseFindingOf(script: XmlElement): NseFinding | null {
  return nseFinding(
    (script.getAttribute("id") ?? "").trim(),
    (script.getAttribute("output") ?? "").trim(),
    nseData(script),
  );
}

const RISK = /Risk factor:\s*(critical|high|medium|low)\b/i;
const CVE = /^CVE-\d{4}-\d{4,}$/i;

export function nseFinding(id: string, output: string, data?: NseNode[]): NseFinding | null {
  const out = output.trim();
  if (!out || /^\s*ERROR\b/i.test(out)) return null;

  if (data?.length) {
    const structured = /vulners/i.test(id) ? fromVulners(data) : fromVulns(data);
    if (structured !== undefined) return structured;
  }

  if (/vulners/i.test(id)) {
    let top = -1;
    for (const m of out.matchAll(/\bCVE-\d{4}-\d{4,}\s+(\d{1,2}(?:\.\d)?)\b/gi)) {
      top = Math.max(top, Number(m[1]));
    }
    if (top < 0)
      return /\bCVE-\d{4}-\d{4,}\b/i.test(out) ? { severity: "MEDIUM", role: "Known CVEs" } : null;
    return { severity: fromScore(top), role: `Known CVEs, highest score ${top}` };
  }

  // nmap prints the state in capitals; "NOT VULNERABLE" is taken out before looking.
  const said = out.replace(/\bNOT VULNERABLE\b/gi, "");
  if (!/\bVULNERABLE\b/.test(said)) return null;
  const likely = /\bLIKELY VULNERABLE\b/.test(said) && !/State:\s*VULNERABLE\b/.test(said);
  const risk = said.match(RISK)?.[1]?.toUpperCase() as NseFinding["severity"] | undefined;
  return {
    severity: risk ?? (likely ? "MEDIUM" : "HIGH"),
    role: likely ? "Reported likely vulnerable" : "Reported vulnerable",
  };
}

const elem = (items: NseNode[] | undefined, key: string): string | undefined =>
  items?.find((n) => n.key === key && n.value !== undefined)?.value;

/**
 * vulners: one table per software, each holding a table per CVE or exploit with `id`, `cvss`
 * and `is_exploit` elements. Undefined when the data is not shaped like that.
 */
function fromVulners(data: NseNode[]): NseFinding | null | undefined {
  const entries: Array<{ id: string; score?: number; exploit: boolean }> = [];
  let shaped = false;
  const walk = (nodes: NseNode[], depth: number) => {
    for (const n of nodes) {
      if (!n.items || depth > 4) continue;
      const id = elem(n.items, "id");
      if (id && elem(n.items, "cvss") !== undefined) {
        shaped = true;
        const score = Number(elem(n.items, "cvss"));
        entries.push({
          id,
          score: Number.isFinite(score) ? score : undefined,
          exploit: /^true$/i.test(elem(n.items, "is_exploit") ?? ""),
        });
      } else walk(n.items, depth + 1);
    }
  };
  walk(data, 0);
  if (!shaped) return undefined;
  const cves = entries.filter((e) => CVE.test(e.id));
  // With no CVE among them (only exploit entries), the entries themselves are what there is.
  const scored = (cves.length ? cves : entries).filter((e) => e.score !== undefined);
  const top = scored.length ? Math.max(...scored.map((e) => e.score!)) : -1;
  const list = [...new Map(cves.map((e) => [e.id.toUpperCase(), e])).values()]
    .map((e) => ({ id: e.id.toUpperCase(), score: e.score }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.id.localeCompare(b.id));
  const exploit = entries.some((e) => e.exploit);
  return {
    severity: top < 0 ? "MEDIUM" : fromScore(top),
    role: top < 0 ? "Known CVEs" : `Known CVEs, highest score ${top}`,
    ...(list.length ? { cves: list } : {}),
    ...(top >= 0 ? { score: top } : {}),
    ...(exploit ? { exploit: true } : {}),
  };
}

/**
 * The `vulns` library most `*-vuln-*` scripts report with: a table per issue holding `state`,
 * `title`, `ids`, `risk_factor` and `scores`. Null when every issue says it is not vulnerable
 * or could not be tested; undefined when the data is not shaped like that.
 */
function fromVulns(data: NseNode[]): NseFinding | null | undefined {
  // Other scripts have a `state` element too (a port's, a service's): only these words count.
  const issues = data.filter((n) => /VULNERABLE|UNKNOWN/i.test(elem(n.items, "state") ?? ""));
  if (!issues.length) return undefined;
  const order = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
  let best: NseFinding | undefined;
  const cves = new Map<string, number | undefined>();
  let likelyOnly = true;
  for (const issue of issues) {
    const state = (elem(issue.items, "state") ?? "").toUpperCase();
    const said = state.replace(/\bNOT VULNERABLE\b/g, "");
    if (!/\bVULNERABLE\b/.test(said)) continue;
    const likely = /\bLIKELY VULNERABLE\b/.test(said);
    if (!likely) likelyOnly = false;
    const scores = issue.items?.find((n) => n.key === "scores")?.items ?? [];
    const numbers = scores.map((s) => Number(s.value)).filter((n) => Number.isFinite(n));
    const top = numbers.length ? Math.max(...numbers) : undefined;
    const risk = (elem(issue.items, "risk_factor") ?? "").toUpperCase();
    const severity = (order as readonly string[]).includes(risk)
      ? (risk as NseFinding["severity"])
      : top !== undefined
        ? fromScore(top)
        : likely
          ? "MEDIUM"
          : "HIGH";
    for (const idNode of issue.items?.find((n) => n.key === "ids")?.items ?? []) {
      const id = idNode.value?.replace(/^CVE:/i, "").trim().toUpperCase() ?? "";
      if (CVE.test(id)) cves.set(id, top);
    }
    if (!best || order.indexOf(severity) > order.indexOf(best.severity)) {
      best = {
        severity,
        role: "",
        title: elem(issue.items, "title") || issue.key || undefined,
        ...(top !== undefined ? { score: top } : {}),
      };
    }
  }
  if (!best) return null;
  best.role = likelyOnly ? "Reported likely vulnerable" : "Reported vulnerable";
  if (cves.size) best.cves = [...cves].map(([id, score]) => ({ id, score }));
  return best;
}

function fromScore(score: number): NseFinding["severity"] {
  if (score >= 9) return "CRITICAL";
  if (score >= 7) return "HIGH";
  if (score >= 4) return "MEDIUM";
  return "LOW";
}

/** CVE ids with their scores as one line: `CVE-2023-38408 (9.8), CVE-2023-1 (5)` and a count. */
export function cveLine(cves: NseFinding["cves"], max = 8): string {
  if (!cves?.length) return "";
  const shown = cves
    .slice(0, max)
    .map((c) => (c.score !== undefined ? `${c.id} (${c.score})` : c.id));
  return cves.length > max ? `${shown.join(", ")} and ${cves.length - max} more` : shown.join(", ");
}

/**
 * One pass over a drawn graph that strips control characters and direction marks from every
 * string a scan supplied (see src/lib/text.ts). Each reader ends in it, so nothing drawn,
 * searched, exported or kept has to be cleaned again.
 */
import type { ParseOk, ParseResult } from "@/lib/graph/bbot";
import type { Fact, GraphData, GraphLink, GraphNode } from "@/lib/graph/types";
import { dict } from "@/lib/dict";
import { mergeHostRows, type HostRow } from "@/lib/graph/hosttable";
import { cleanScanText } from "@/lib/text";

/** A label, a name, a tag: one line. */
const line = (s: string): string => (typeof s === "string" ? cleanScanText(s) : s);
/** A summary or a fact's value: may run over several lines. */
const lines = (s: string): string => (typeof s === "string" ? cleanScanText(s, true) : s);

function cleanFacts(facts: Fact[]): Fact[] {
  let same = true;
  const out = facts.map((f) => {
    const k = line(f.k);
    const v = lines(f.v);
    if (k === f.k && v === f.v) return f;
    same = false;
    return { k, v };
  });
  return same ? facts : out;
}

function cleanStrings(items: string[]): string[] {
  const out = items.map(line);
  return out.every((s, i) => s === items[i]) ? items : out;
}

function cleanServices(services: GraphNode["services"]): GraphNode["services"] {
  if (!services) return services;
  const out: Record<number, string> = {};
  let same = true;
  for (const [port, name] of Object.entries(services)) {
    const clean = line(name);
    if (clean !== name) same = false;
    out[Number(port)] = clean;
  }
  return same ? services : out;
}

function cleanNode(n: GraphNode, id: string): GraphNode {
  const next: GraphNode = {
    ...n,
    id,
    label: line(n.label),
    zone: line(n.zone),
    role: line(n.role),
    summary: lines(n.summary),
    facts: cleanFacts(n.facts),
    tags: cleanStrings(n.tags),
  };
  if (n.services) next.services = cleanServices(n.services);
  const same =
    id === n.id &&
    next.label === n.label &&
    next.zone === n.zone &&
    next.role === n.role &&
    next.summary === n.summary &&
    next.facts === n.facts &&
    next.tags === n.tags &&
    next.services === n.services;
  return same ? n : next;
}

/** A host table row with clean text (see GraphData.hosts). */
function cleanHostRow(r: HostRow): HostRow {
  const services: Record<number, string> = {};
  for (const [port, name] of Object.entries(r.services)) services[Number(port)] = line(name);
  return {
    ...r,
    id: line(r.id),
    address: line(r.address),
    label: line(r.label),
    names: r.names.map(line),
    services,
    web: r.web.map(line),
    titles: r.titles.map(lines),
    findings: r.findings.map((f) => ({
      ...f,
      id: line(f.id),
      title: line(f.title),
      detail: lines(f.detail),
    })),
  };
}

/**
 * The graph with clean text. A graph with nothing to clean is returned as it is. An id that
 * cleans to the id of a node already there is that node: the later one is dropped and its
 * links go to the first.
 */
export function cleanGraph(graph: GraphData): GraphData {
  const ids = dict<string>();
  const seen = new Set<string>();
  let changed = false;
  const nodes: GraphNode[] = [];
  for (const n of graph.nodes) {
    const id = line(n.id);
    ids[n.id] = id;
    if (seen.has(id)) {
      changed = true;
      continue;
    }
    seen.add(id);
    const clean = cleanNode(n, id);
    if (clean !== n) changed = true;
    nodes.push(clean);
  }
  const links: GraphLink[] = [];
  const keep = new Set<string>();
  for (const l of graph.links) {
    const source = ids[l.source] ?? line(l.source);
    const target = ids[l.target] ?? line(l.target);
    const label = line(l.label);
    if (source !== l.source || target !== l.target || label !== l.label) {
      changed = true;
      // Two links that now run between the same nodes with the same name are one link.
      const key = `${source}\u0000${target}\u0000${label}`;
      if (keep.has(key)) continue;
      keep.add(key);
      links.push({ source, target, label });
    } else {
      links.push(l);
    }
  }
  const title = line(graph.title);
  const kicker = line(graph.kicker);
  // The host table kept beside a run too big to draw reads the same strings.
  const hosts = graph.hosts ? mergeHostRows([], graph.hosts.map(cleanHostRow)) : undefined;
  if (!changed && !hosts && title === graph.title && kicker === graph.kicker) return graph;
  return { ...graph, title, kicker, nodes, links, ...(hosts ? { hosts } : {}) };
}

/** A parse result with a clean graph, note and scan details. */
export function cleanParse<T extends ParseResult>(result: T): T {
  if (!result.ok) return result;
  const out: ParseOk = { ...result, graph: cleanGraph(result.graph), note: line(result.note) };
  if (result.scan) {
    const s = result.scan;
    out.scan = {
      ...s,
      subject: line(s.subject),
      ...(s.run != null ? { run: line(s.run) } : {}),
      ...(s.profile != null ? { profile: line(s.profile) } : {}),
    };
  }
  return out as T;
}

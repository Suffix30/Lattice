/**
 * Lattice's version, and a block of plain text to paste into a bug report. The block holds
 * counts and Lattice's own words only: no host, address, name, title or anything else a scan
 * said about its target, so it is safe to share.
 */
import { version } from "../../package.json";
import { KNOWN_BBOT_TYPES, typeOf } from "@/lib/graph/bbot";
import type { GraphData, Kind } from "@/lib/graph/types";

export const VERSION: string = version;

/** A BBOT type name as BBOT writes them. Anything else could be text from the scan. */
const TYPE_NAME = /^[A-Z][A-Z0-9_]{0,39}$/;

/**
 * Event types on the map that Lattice draws as hosts because it doesn't know them, with how
 * many of each. A type that doesn't look like a BBOT type name is counted as "(other)".
 */
export function unknownTypes(graph: Pick<GraphData, "nodes">): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const n of graph.nodes) {
    const t = typeOf(n);
    if (!t || KNOWN_BBOT_TYPES.has(t)) continue;
    const name = TYPE_NAME.test(t) ? t : "(other)";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export type DiagnosticsInput = {
  graph: Pick<GraphData, "nodes" | "links">;
  view: string;
  /** Hosts on the world map. */
  placed: number;
  /** Live feed state, if one is on. */
  live?: string;
  /** Runs waiting for review. */
  pending: number;
  userAgent?: string;
};

const KIND_ORDER: Kind[] = ["host", "port", "web", "tech", "finding", "mail", "net"];

export function diagnostics(d: DiagnosticsInput): string {
  const kinds = KIND_ORDER.map((k) => [k, d.graph.nodes.filter((n) => n.kind === k).length])
    .filter(([, n]) => n)
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  const unknown = unknownTypes(d.graph);
  const ua = (d.userAgent ?? "").replace(/[^\x20-\x7e]/g, "").slice(0, 200);
  return [
    `Lattice ${VERSION}`,
    `View: ${d.view}`,
    `Map: ${d.graph.nodes.length} nodes, ${d.graph.links.length} links${kinds ? ` (${kinds})` : ""}`,
    `World map: ${d.placed} placed`,
    `Live feed: ${d.live ?? "none"}`,
    `Waiting for review: ${d.pending}`,
    `Unknown BBOT event types: ${unknown.length ? unknown.map(([t, n]) => `${t} ${n}`).join(", ") : "none"}`,
    ...(ua ? [`Browser: ${ua}`] : []),
  ].join("\n");
}

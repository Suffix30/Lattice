/**
 * A node's facts as its details show them. Facts the heading and summary already say are left
 * out, and the scanner's own bookkeeping (event type, module, how it was found) is kept apart,
 * to be unfolded when wanted.
 */
import type { GraphNode } from "@/lib/graph/types";

type Facts = GraphNode["facts"];

/** Fields that describe how the scanner found something, not the thing itself. */
const SCANNER_FACTS = new Set([
  "Type",
  "Module",
  "Context",
  "Source",
  "Template",
  "Matcher",
  "Script",
]);

/** `shownElsewhere`: other text on screen beside the heading, such as the name you gave. */
export function splitFacts(
  node: GraphNode,
  shownElsewhere: string[] = [],
): { main: Facts; raw: Facts } {
  const header = [node.label, node.role, node.zone, node.summary, ...shownElsewhere]
    .join(" ")
    .toLowerCase();
  // Whole words only for short values, so a port 22 isn't "said" by a year 2026.
  const words = new Set(header.split(/[\s·,;:/()]+/).filter(Boolean));
  const said = (v: string) => {
    const t = v.trim().toLowerCase();
    return t !== "" && (words.has(t) || (t.length >= 6 && header.includes(t)));
  };
  const main: Facts = [];
  const raw: Facts = [];
  for (const f of node.facts) {
    if (said(f.v)) continue;
    (SCANNER_FACTS.has(f.k) ? raw : main).push(f);
  }
  return { main, raw };
}

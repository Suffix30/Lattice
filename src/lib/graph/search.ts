import { nameFor, type Labels } from "@/lib/graph/labels";
import type { GraphNode } from "@/lib/graph/types";

/** Nodes matching every word of the query, or null when the query is empty. */
export function searchNodes(
  nodes: GraphNode[],
  query: string,
  labels?: Labels,
): GraphNode[] | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const tokens = q.split(/\s+/);
  return nodes.filter((n) => {
    const hay = [
      nameFor(labels, n.id) ?? "",
      n.label,
      n.kind,
      n.zone,
      n.role,
      n.summary,
      n.tags.join(" "),
      n.facts.map((f) => `${f.k} ${f.v}`).join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/** What the map shows before anything has been imported or scanned. */
export const EMPTY_GRAPH = {
  title: "No map yet",
  kicker: "Import a scan or run one",
  nodes: [],
  links: [],
};

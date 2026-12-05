/**
 * How much a change matters, so the list can start with what is worth acting on:
 *
 *   new finding (worse severities first)
 *   > new web origin = new host
 *   > new port
 *   > new technology
 *   > back (a name or port that returned)
 *   > gone
 *
 * Pure, and used on the server (to order what is kept and sent) and by the page.
 */
import type { Change } from "@/lib/monitor/inventory";

const SEVERITY: Record<string, number> = {
  CRITICAL: 50,
  HIGH: 40,
  MEDIUM: 30,
  LOW: 20,
  INFO: 10,
};

/** A finding with no severity (BBOT's plain FINDING, nmap scripts) counts as medium. */
const UNRATED = 30;

export function importance(change: Pick<Change, "type" | "kind" | "severity">): number {
  if (change.type === "gone") return 10;
  if (change.type === "back") return 30;
  switch (change.kind) {
    case "finding":
      return 100 + (SEVERITY[change.severity ?? ""] ?? UNRATED);
    case "web":
    case "host":
      return 80;
    case "port":
      return 60;
    default:
      return 40;
  }
}

/** Most important first; ties by name, so the order never shuffles between reads. */
export function byImportance<T extends Pick<Change, "type" | "kind" | "severity" | "label">>(
  a: T,
  b: T,
): number {
  return importance(b) - importance(a) || a.label.localeCompare(b.label);
}

export function rank<T extends Pick<Change, "type" | "kind" | "severity" | "label">>(
  changes: T[],
): T[] {
  return [...changes].sort(byImportance);
}

const KIND_WORD = {
  host: "host",
  port: "port",
  finding: "finding",
  web: "web origin",
  tech: "technology",
} as const;

/** "new high finding", "new host", "gone port": a short name for the kind of change. */
export function describeChange(change: Pick<Change, "type" | "kind" | "severity">): string {
  const sev =
    change.kind === "finding" && change.severity ? `${change.severity.toLowerCase()} ` : "";
  return `${change.type} ${sev}${KIND_WORD[change.kind]}`;
}

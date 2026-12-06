/**
 * Names the person gives to hosts, so "10.0.0.204" can show as "This PC" or "Pi5".
 * Stored per address (IP, or hostname) in the browser, inside the set in use (see sets.ts), so
 * they stick across scans without leaking onto another network's hosts.
 */
import { own } from "@/lib/dict";
import { DEFAULT_SET, storageKey } from "@/lib/graph/sets";
import { isString, readDict, writeJson } from "@/lib/storage";

export type Labels = Record<string, string>;

export function loadLabels(set = DEFAULT_SET): Labels {
  return readDict(storageKey("labels", set), isString);
}

/** Storage can be unavailable (private window, blocked): then names just won't persist. */
export function saveLabels(labels: Labels, set = DEFAULT_SET): void {
  writeJson(storageKey("labels", set), labels);
}

/** The key a host is labelled under: its IP, or its hostname. Null for ports, tech, etc. */
export function addressFromId(id: string): string | null {
  if (id.startsWith("ip:")) return id.slice(3);
  if (id.startsWith("dns:")) return id.slice(4);
  return null;
}

/** The custom name for a graph node, or null if none is set. */
export function nameFor(labels: Labels | undefined, id: string): string | null {
  if (!labels) return null;
  const addr = addressFromId(id);
  return (addr && own(labels, addr)) || null;
}

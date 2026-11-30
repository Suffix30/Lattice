/**
 * Names the person gives to hosts, so "10.0.0.204" can show as "This PC" or "Pi5".
 * Stored per address (IP, or hostname) in the browser, so they stick across scans.
 */
const KEY = "lattice.labels";

export type Labels = Record<string, string>;

export function loadLabels(): Labels {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return v && typeof v === "object" ? (v as Labels) : {};
  } catch {
    return {};
  }
}

export function saveLabels(labels: Labels): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(labels));
  } catch {
    /* storage unavailable (private window, blocked) — names just won't persist. */
  }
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
  return addr && labels[addr] ? labels[addr] : null;
}

/**
 * Named sets of host names and scope marks. 192.168.1.1 is "Home router" at home and some
 * other box on a client's network, so names and marks belong to a set, not to the bare
 * address. One set is in use at a time; "Default" keeps what was stored before sets existed.
 */
export const DEFAULT_SET = "Default";
const SETS_KEY = "lattice.sets";

export type SetList = { current: string; names: string[] };

/** Where a set's names or marks are kept. Default uses the original keys. */
export function storageKey(kind: "labels" | "scope" | "rules" | "notes", set: string): string {
  return set === DEFAULT_SET ? `lattice.${kind}` : `lattice.${kind}.${set}`;
}

/** A set name as typed, cleaned up, or null if it can't be one. */
export function cleanSetName(raw: string): string | null {
  const printable = [...raw].filter((c) => c >= " " && c !== "\u007f").join("");
  const name = printable.trim().slice(0, 40);
  return name ? name : null;
}

export function loadSets(): SetList {
  try {
    const v = JSON.parse(localStorage.getItem(SETS_KEY) ?? "null") as unknown;
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const names = Array.isArray(o.names)
        ? o.names.filter((n): n is string => typeof n === "string" && n.length > 0)
        : [];
      if (!names.includes(DEFAULT_SET)) names.unshift(DEFAULT_SET);
      const current =
        typeof o.current === "string" && names.includes(o.current) ? o.current : DEFAULT_SET;
      return { current, names };
    }
  } catch {
    /* fall through */
  }
  return { current: DEFAULT_SET, names: [DEFAULT_SET] };
}

export function saveSets(sets: SetList): void {
  try {
    localStorage.setItem(SETS_KEY, JSON.stringify(sets));
  } catch {
    /* storage off — the set just won't be remembered. */
  }
}

/** Drop a set's stored names, marks, scope rules, statuses and notes. */
export function clearSet(set: string): void {
  try {
    localStorage.removeItem(storageKey("labels", set));
    localStorage.removeItem(storageKey("scope", set));
    localStorage.removeItem(storageKey("rules", set));
    localStorage.removeItem(storageKey("notes", set));
  } catch {
    /* storage off */
  }
}

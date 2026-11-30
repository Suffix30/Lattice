/**
 * Scan-snapshot history, kept in the browser (never written to disk or the repo). Capped
 * per target so monitoring over time can't grow without bound. Each snapshot is small.
 */
import type { Snapshot } from "@/lib/monitor/snapshot";

const KEY = "lattice.snapshots";
const MAX_PER_TARGET = 30;

type Store = Record<string, Snapshot[]>;

function load(): Store {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return v && typeof v === "object" ? (v as Store) : {};
  } catch {
    return {};
  }
}

function save(store: Store): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* storage unavailable — monitoring just won't remember past runs. */
  }
}

/** Snapshots for a target, oldest first. */
export function loadSnapshots(target: string): Snapshot[] {
  return load()[target] ?? [];
}

/** All targets that have snapshot history, most-recently-seen first. */
export function listTargets(): Array<{ target: string; count: number; at: number }> {
  const store = load();
  return Object.entries(store)
    .map(([target, list]) => ({ target, count: list.length, at: list.at(-1)?.at ?? 0 }))
    .sort((a, b) => b.at - a.at);
}

/** Append a snapshot, pruning the oldest past the cap. Returns the target's new history. */
export function addSnapshot(snap: Snapshot): Snapshot[] {
  const store = load();
  const list = store[snap.target] ?? [];
  list.push(snap);
  while (list.length > MAX_PER_TARGET) list.shift();
  store[snap.target] = list;
  save(store);
  return list;
}

/** Forget a target's history, or all of it when no target is given. */
export function clearSnapshots(target?: string): void {
  if (!target) {
    save({});
    return;
  }
  const store = load();
  delete store[target];
  save(store);
}

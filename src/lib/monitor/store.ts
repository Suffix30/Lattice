/**
 * Scan-snapshot history, kept in the browser (never written to disk or the repo). Capped
 * per history so monitoring over time can't grow without bound.
 *
 * A history is one thing scanned one way: the target, the scanner and its profile, and
 * where it ran. Runs are only ever compared within a history, so a different scanner or a
 * different file never shows up as hosts that came or went.
 */
import { dict, own, ownDict } from "@/lib/dict";
import type { Snapshot } from "@/lib/monitor/snapshot";

const KEY = "lattice.snapshots.v2";
/** Histories from before runs were told apart: keyed by a bare title, so not comparable. */
const OLD_KEY = "lattice.snapshots";
const MAX_PER_TARGET = 30;

type Store = Record<string, Snapshot[]>;

function load(): Store {
  try {
    if (localStorage.getItem(OLD_KEY) != null) localStorage.removeItem(OLD_KEY);
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    // A history is named after the scan's target, which a scan file chooses.
    return ownDict(v, (list): list is Snapshot[] => Array.isArray(list));
  } catch {
    return dict();
  }
}

/**
 * Write the store. When the browser's storage is full, the oldest runs are dropped (never
 * the newest of the history named in `keep`) until it fits. False when it still doesn't.
 */
function save(store: Store, keep?: string): boolean {
  for (;;) {
    try {
      localStorage.setItem(KEY, JSON.stringify(store));
      return true;
    } catch {
      // Storage is full or off. Make room by forgetting the oldest run anywhere.
      let oldest: { key: string; at: number } | null = null;
      for (const [key, list] of Object.entries(store)) {
        if (!list.length || (key === keep && list.length === 1)) continue;
        if (!oldest || list[0].at < oldest.at) oldest = { key, at: list[0].at };
      }
      if (!oldest) return false;
      store[oldest.key].shift();
      if (!store[oldest.key].length) delete store[oldest.key];
    }
  }
}

/** Snapshots in a history, oldest first. */
export function loadSnapshots(target: string): Snapshot[] {
  return own(load(), target) ?? [];
}

/** All histories, most-recently-seen first. */
export function listTargets(): Array<{ target: string; count: number; at: number }> {
  const store = load();
  return Object.entries(store)
    .map(([target, list]) => ({ target, count: list.length, at: list.at(-1)?.at ?? 0 }))
    .sort((a, b) => b.at - a.at);
}

/**
 * Add a snapshot, pruning the oldest past the cap. A run already in its history (the same
 * scan drawn again) replaces its earlier copy in place instead of being added again.
 * False when the browser would not store it.
 */
export function addSnapshot(snap: Snapshot): boolean {
  const store = load();
  const list = own(store, snap.target) ?? [];
  const at = snap.run ? list.findIndex((s) => s.run === snap.run) : -1;
  if (at >= 0) list[at] = snap;
  else list.push(snap);
  while (list.length > MAX_PER_TARGET) list.shift();
  store[snap.target] = list;
  return save(store, snap.target);
}

/** Forget a history, or all of them when none is named. */
export function clearSnapshots(target?: string): void {
  if (!target) {
    save({});
    return;
  }
  const store = load();
  delete store[target];
  save(store);
}

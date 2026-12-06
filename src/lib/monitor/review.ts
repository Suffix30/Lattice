/**
 * Runs whose changes are waiting for you. Every finished run that changed something is kept
 * here, in the browser, until you mark it reviewed, so a Monitor that scans again at 03:00
 * does not replace what the 02:00 run found. Watches have their own list on the server.
 */
import type { SnapshotDiff } from "@/lib/monitor/snapshot";
import { readList, writeJson } from "@/lib/storage";

export type PendingRun = {
  /** The history and the run's time, so the same run is kept once. */
  id: string;
  /** The history it belongs to (see store.ts). */
  key: string;
  title: string;
  at: number;
  /** When the run it was compared with was taken. */
  since: number | null;
  summary: string;
  diff: SnapshotDiff;
};

const KEY = "lattice.review.v1";
const MAX = 50;

const isPending = (p: unknown): p is PendingRun =>
  typeof p === "object" &&
  p !== null &&
  typeof (p as PendingRun).id === "string" &&
  Boolean((p as PendingRun).diff);

function read(): PendingRun[] {
  return readList(KEY, isPending);
}

/** Write the list; when storage is full, the oldest are dropped until it fits. */
function write(list: PendingRun[]): PendingRun[] {
  const next = [...list];
  while (!writeJson(KEY, next)) {
    if (!next.length) break;
    next.pop();
  }
  return next;
}

/** Put back the list from a backup, in place of what is stored. */
export function replacePending(list: PendingRun[]): PendingRun[] {
  return write(list.filter(isPending).slice(0, MAX));
}

/** Runs waiting for review, newest first. */
export function loadPending(): PendingRun[] {
  return read().sort((a, b) => b.at - a.at);
}

/** Keep a run's changes until they are reviewed. The newest are kept when there are too many. */
export function addPending(run: Omit<PendingRun, "id">): PendingRun[] {
  const id = `${run.key}|${run.at}`;
  const list = [{ ...run, id }, ...read().filter((p) => p.id !== id)]
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX);
  return write(list);
}

/** Mark runs reviewed: they leave the list. */
export function markReviewed(ids: string[] | "all"): PendingRun[] {
  if (ids === "all") return write([]);
  const drop = new Set(ids);
  return write(read().filter((p) => !drop.has(p.id)));
}

/** Forget the waiting runs of a history whose runs were cleared. */
export function dropHistory(key: string): PendingRun[] {
  return write(read().filter((p) => p.key !== key));
}

/**
 * The decisions behind Changes, kept apart from the page so they can be tested: whether a run
 * drawn on the map is saved in a history (and which), and what it is compared with. The page
 * does the storing and the showing (LatticeApp.tsx); nothing here touches either.
 */
import type { ParseOk } from "@/lib/graph/bbot";
import type { ScanFormat } from "@/lib/graph/import";
import type { GraphData } from "@/lib/graph/types";
import {
  diffSnapshots,
  diffSummary,
  snapshotFromGraph,
  type Snapshot,
  type SnapshotDiff,
} from "@/lib/monitor/snapshot";

/** A history to save a run in: `key` names it, `run` is the run's own id (may be empty). */
export type History = { key: string; run: string };

/** Where a drawn run goes: a history, or why it is left out (no `why`: say nothing). */
export type HistoryChoice = { history?: History; label?: string; why?: string };

/**
 * Which history a drawn run belongs to, or why it is left out of Changes. Only a run known to
 * be complete is saved: hosts a partial run never reached would read as hosts that went. A
 * run cut to fit on the map is saved when it holds every host in its own table (`graph.hosts`).
 *
 * - `partial`: the scan was stopped or is still running (said by whoever drew it).
 * - `history`: a scan Lattice ran knows its own history.
 * - `named`: a map with a title of its own (the sample, a watch's run) is not an import.
 * - `fromLiveFeed`: a live feed finishing without a history is not saved.
 * - Otherwise an imported file is saved only when it says what was scanned and that the scan
 *   finished, in the history of that subject, scanner and profile.
 */
export function historyOf(
  result: Pick<ParseOk, "scan" | "cut"> & {
    format: ScanFormat;
    graph?: Pick<GraphData, "hosts">;
  },
  opts: { partial?: string; history?: History } | undefined,
  named: boolean,
  fromLiveFeed: boolean,
): HistoryChoice {
  if (opts?.partial) return { why: opts.partial };
  // A run too big to draw whole is complete all the same when it carries the table of every
  // host it found: that table is what is saved and compared.
  if (result.cut && !result.graph?.hosts) return { why: "Not every host fitted on the map" };
  if (opts?.history) return { history: opts.history };
  if (named || fromLiveFeed) return {};
  const scan = result.scan;
  if (!scan?.subject) return { why: "This file doesn't say what was scanned" };
  if (scan.finished !== true) return { why: "This file is from a scan that had not finished" };
  return {
    history: {
      key: ["import", result.format, scan.subject, scan.profile ?? ""].join("|"),
      run: scan.run ?? "",
    },
    label: scan.subject,
  };
}

/** A run ready to save, and its comparison with the run before it. */
export type PlannedRun = {
  snap: Snapshot;
  prev: Snapshot | null;
  diff: SnapshotDiff;
  /** One line of what changed, or null when nothing did. */
  summary: string | null;
  /** The same run drawn again (a reload, the same file twice): not a new run. */
  again: boolean;
  /** A new run that changed something: it waits for review. */
  waiting: boolean;
};

/**
 * The snapshot of a run and what it is compared with, given the history so far (oldest
 * first). A run already in the history keeps its place and its time, and is compared with
 * the run before it; a new run is compared with the last one.
 */
export function planRun(
  list: Snapshot[],
  graph: GraphData,
  history: History,
  kicker: string | undefined,
  now?: number,
): PlannedRun {
  const at = history.run ? list.findIndex((s) => s.run === history.run) : -1;
  const again = at >= 0;
  const prev = (again ? list[at - 1] : list.at(-1)) ?? null;
  const snap = snapshotFromGraph(graph, history.key, kicker);
  if (now !== undefined) snap.at = now;
  if (history.run) snap.run = history.run;
  if (again) snap.at = list[at].at;
  const diff = diffSnapshots(prev, snap);
  const summary = diffSummary(diff);
  return { snap, prev, diff, summary, again, waiting: Boolean(summary && !again) };
}

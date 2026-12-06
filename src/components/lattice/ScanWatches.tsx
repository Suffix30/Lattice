import { useState } from "react";
import { Rhythm } from "@/components/lattice/Rhythm";
import { getRunLog, getWatchRuns } from "@/lib/monitor/api";
import { ChangeList, UnreadBadge } from "@/components/lattice/ChangeList";
import { scanLine, scanTrouble, scanWhat } from "@/lib/monitor/scanline";
import { summaryParts } from "@/lib/monitor/webhook";
import type { LogEntry, RunRecord, ScanWatchView } from "@/lib/monitor/watches.server";

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const stamp = (ms: number) =>
  new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

function runLine(run: RunRecord): string {
  if (run.baseline) return "Baseline";
  const parts = summaryParts(run.tally);
  return parts.length ? parts.join(" · ") : "No changes";
}

const OUTCOME_WORDS: Record<string, string> = {
  complete: "complete",
  empty: "complete, nothing found",
  "timed-out": "hit its time limit",
  interrupted: "interrupted",
  preempted: "stopped for a scan started by hand",
  failed: "failed",
  skipped: "skipped",
};

function logLine(e: LogEntry): string {
  const found =
    e.hosts != null || e.ports != null ? ` · ${e.hosts ?? 0} hosts, ${e.ports ?? 0} ports` : "";
  const secs = Math.max(0, Math.round((e.endedAt - e.startedAt) / 1000));
  const took = secs >= 60 ? `${Math.round(secs / 60)} min` : `${secs} s`;
  return `${OUTCOME_WORDS[e.outcome] ?? e.outcome} · ${took}${found}`;
}

/** Every scan this watch has ended, newest first, with why when it didn't complete. */
function RunLog({ watch }: { watch: string }) {
  const [entries, setEntries] = useState<LogEntry[] | null>(null);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function toggle() {
    const next = !shown;
    setShown(next);
    if (next) {
      setProblem(null);
      void getRunLog({ data: { watch } })
        .then(setEntries)
        .catch((e) => setProblem(e instanceof Error ? e.message : "Couldn't read the run log."));
    }
  }

  return (
    <div className="grid gap-1">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={shown}
        className="justify-self-start text-muted underline-offset-2 hover:underline"
      >
        {shown ? "Hide" : "Show"} the run log
      </button>
      {shown && problem && <p className="text-pretty text-muted">{problem}</p>}
      {shown && !problem && entries && entries.length === 0 && (
        <p className="text-pretty text-muted">No scan has ended yet.</p>
      )}
      {shown && entries && entries.length > 0 && (
        <ul className="grid" aria-label="Run log">
          {entries.slice(0, 40).map((e, i) => (
            <li key={`${e.runId}-${i}`} className="grid px-1 py-1">
              <span className="truncate text-sm text-fg">
                {stamp(e.endedAt)} · {logLine(e)}
              </span>
              {e.reason && <span className="text-pretty text-muted">{e.reason}</span>}
              {e.shots && <span className="text-pretty text-muted">{e.shots}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const DOT = { running: "#7aa7ff", queued: "#f5c26b", ok: "#5ee6a0", trouble: "#ff6b6b" };

/**
 * The scan watches: scans Lattice starts on its own, each with its state, how its last run
 * ended and when it runs next. Read-only, like the folder watches: they are set up by hand
 * in config.json (see the README). Clicking a complete run draws it on the map.
 */
export function ScanWatches({
  scans,
  onDraw,
  onChanged,
}: {
  scans: ScanWatchView[];
  /** Changes were marked reviewed, so the counts should be read again. */
  onChanged: () => void;
  onDraw: (
    watch: { id: string; name: string },
    run: RunRecord,
    before: RunRecord | undefined,
  ) => Promise<string | null>;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [note, setNote] = useState<string | null>(null);

  function toggle(id: string) {
    setNote(null);
    if (open === id) {
      setOpen(null);
      return;
    }
    setOpen(id);
    setRuns([]);
    void getWatchRuns({ data: { watch: id } })
      .then(setRuns)
      .catch(() => setRuns([]));
  }

  if (!scans.length) return null;
  return (
    <ul className="grid gap-2" aria-label="Scan watches">
      {scans.map((w) => {
        const dot =
          w.status.state === "running"
            ? DOT.running
            : w.status.state === "queued"
              ? DOT.queued
              : scanTrouble(w)
                ? DOT.trouble
                : DOT.ok;
        return (
          <li key={w.id} className="rounded-xl border border-line">
            <button
              type="button"
              onClick={() => toggle(w.id)}
              aria-expanded={open === w.id}
              className="grid w-full grid-cols-1 gap-0.5 rounded-xl px-3 py-2 text-left hover:bg-surface-2"
            >
              <span className="flex items-center gap-2 text-sm text-fg">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: dot }}
                />
                <span className="truncate">{w.name}</span>
                <UnreadBadge count={w.unread} />
              </span>
              <span className="text-pretty text-muted">{scanLine(w, clock)}</span>
              <span className="truncate text-muted">{scanWhat(w)}</span>
            </button>
            {open === w.id && (
              <div className="grid gap-2 border-t border-line px-3 py-2">
                <ChangeList watch={w.id} onChanged={onChanged} />
                <RunLog watch={w.id} />
                <Rhythm watch={w.id} scan />
                {runs.length === 0 ? (
                  <p className="text-pretty text-muted">No complete runs yet.</p>
                ) : (
                  <ul className="grid">
                    {runs.map((r, i) => (
                      <li key={r.key}>
                        <button
                          type="button"
                          onClick={() => {
                            setNote(null);
                            void onDraw(w, r, runs[i + 1]).then((why) => setNote(why));
                          }}
                          className="flex min-h-9 w-full flex-col justify-center rounded-lg px-2 py-1.5 text-left hover:bg-surface-2"
                        >
                          <span className="truncate text-sm text-fg">
                            {stamp(r.at)} · {r.hosts} hosts
                          </span>
                          <span className="truncate text-muted">
                            {runLine(r)}
                            {r.more ? ` (+${r.more} more)` : ""}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {note && <p className="text-pretty text-fg">{note}</p>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

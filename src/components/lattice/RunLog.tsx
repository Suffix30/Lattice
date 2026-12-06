import { useEffect, useState } from "react";
import { getRunHistory } from "@/lib/scan/api";
import type { RunLogEntry } from "@/lib/scan/types";

const BY: Record<RunLogEntry["by"], string> = {
  you: "You",
  monitor: "Monitor timer",
  watch: "Watch",
  ai: "An AI tool",
};

const RESULT: Record<RunLogEntry["result"], string> = {
  running: "running",
  done: "finished",
  failed: "failed",
  stopped: "stopped",
  interrupted: "cut off",
};

function when(ms: number): string {
  return new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Every scan Lattice has started, with who started it, the exact command, where it left
 * from and how it ended: the answer to "was that you, at 02:14?".
 */
export function RunLog({ active, refreshKey }: { active: boolean; refreshKey: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<RunLogEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !active) return;
    let stale = false;
    getRunHistory({ data: {} })
      .then((next) => {
        if (stale) return;
        setRows(next);
        setProblem(null);
      })
      .catch((e: unknown) => {
        if (!stale) setProblem(e instanceof Error ? e.message : "Couldn't read the run log.");
      });
    return () => {
      stale = true;
    };
  }, [open, active, refreshKey]);

  return (
    <div className="grid gap-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="h-8 justify-self-start rounded-full border border-line px-3 text-muted hover:text-fg"
      >
        {open ? "Hide" : "Show"} the run log
      </button>
      {open && problem && <p className="text-fg">{problem}</p>}
      {open && rows && rows.length === 0 && (
        <p className="text-muted">No scan has been started from this copy of Lattice yet.</p>
      )}
      {open && rows && rows.length > 0 && (
        <ul
          aria-label="Run log"
          className="grid max-h-56 gap-1.5 overflow-y-auto rounded-xl border border-line bg-bg p-2"
        >
          {rows.map((r) => (
            <li key={r.id} className="grid gap-0.5 text-[11px] leading-snug">
              <span className="text-fg tabular-nums">
                {when(r.startedAt)} · {BY[r.by]}
                {r.watch ? ` “${r.watch}”` : ""} · {RESULT[r.result]}
                {r.reason ? ` (${r.reason})` : ""}
              </span>
              <span className="break-all text-muted">
                {r.location} → {r.target}
                {r.from ? ` · from ${r.from}` : ""}
              </span>
              <code className="break-all font-mono text-muted">{r.command}</code>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

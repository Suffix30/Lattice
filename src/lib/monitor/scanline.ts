/**
 * The lines the Watches panel shows for a scan watch: what it is doing now, how its last run
 * ended, and when it runs next. Kept apart from the panel so they can be tested.
 */
import type { Outcome } from "@/lib/monitor/scheduler.server";
import type { ScanWatchView } from "@/lib/monitor/watches.server";

const ENGINE = { builtin: "Built-in", nmap: "nmap", bbot: "BBOT" } as const;

const OUTCOME: Record<Outcome, string> = {
  complete: "complete",
  empty: "complete, nothing found",
  "timed-out": "hit its time limit",
  interrupted: "interrupted",
  preempted: "stopped for a scan started by hand",
  failed: "failed",
  skipped: "skipped",
};

export function every(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min % 1440 === 0) return min === 1440 ? "every day" : `every ${min / 1440} days`;
  if (min % 60 === 0) return min === 60 ? "every hour" : `every ${min / 60} hours`;
  return `every ${min} minutes`;
}

/** Where and what: "nmap · This PC · 127.0.0.1 · every 30 minutes". */
export function scanWhat(w: ScanWatchView): string {
  const where =
    w.location === "local"
      ? "This PC"
      : w.location.startsWith("wsl:")
        ? `WSL · ${w.location.slice(4)}`
        : w.location.replace(/^vbox:/, "VM · ");
  const targets =
    w.targets.length > 2 ? `${w.targets[0]} +${w.targets.length - 1}` : w.targets.join(", ");
  const parts = [ENGINE[w.engine], where, targets, every(w.everyMs)];
  if (w.quiet) parts.push(`quiet ${w.quiet}`);
  if (w.excluded) parts.push(`${w.excluded} left out`);
  return parts.join(" · ");
}

/** The watch's state now, its last outcome and its next run, as one or two sentences. */
export function scanLine(w: ScanWatchView, time: (ms: number) => string, now = Date.now()): string {
  const s = w.status;
  const parts: string[] = [];
  if (s.state === "running") {
    parts.push(`Scanning${s.runningSince ? ` since ${time(s.runningSince)}` : ""}.`);
  } else if (s.state === "queued") {
    parts.push("Due, waiting for its location to be free.");
  }
  if (s.last) {
    const how = OUTCOME[s.last.outcome] ?? s.last.outcome;
    const found =
      (s.last.outcome === "complete" || s.last.outcome === "empty") && s.last.hosts != null
        ? `, ${s.last.hosts} ${s.last.hosts === 1 ? "host" : "hosts"}`
        : "";
    const why =
      s.last.reason && s.last.outcome !== "complete" && s.last.outcome !== "empty"
        ? `: ${s.last.reason}`
        : "";
    parts.push(`Last run ${time(s.last.endedAt)} ${how}${found}${why}`.replace(/([^.])$/, "$1."));
  } else if (s.state === "waiting") {
    parts.push("No run yet.");
  }
  if (s.failStreak >= 3) parts.push(`${s.failStreak} failures in a row, so it runs less often.`);
  if (s.state === "waiting") {
    parts.push(
      s.nextDue == null || s.nextDue <= now
        ? "Runs at the next check."
        : `Next run ${time(s.nextDue)}.`,
    );
  }
  if (w.pending)
    parts.push(`${w.pending} ${w.pending === 1 ? "message" : "messages"} waiting to send.`);
  return parts.join(" ");
}

/** Whether the watch needs attention: its last run did not end well. */
export function scanTrouble(w: ScanWatchView): boolean {
  const o = w.status.last?.outcome;
  return o === "failed" || o === "skipped" || o === "timed-out";
}

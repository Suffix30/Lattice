import { summaryParts } from "@/lib/monitor/webhook";
import type { WatchView } from "@/lib/monitor/watches.server";

/**
 * One line that says a watch is alive, so silence never looks like breakage:
 * "last complete run 03:12, 412 hosts, no changes".
 */
export function heartbeat(watch: WatchView, time: (ms: number) => string): string {
  if (watch.state === "error") return watch.error || "Can't read this watch.";
  const last = watch.last;
  if (!last) {
    return watch.checkedAt
      ? "No complete run yet. Checking the folder every 30 seconds."
      : "Waiting for the first check.";
  }
  const hosts = `${last.hosts} ${last.hosts === 1 ? "host" : "hosts"}`;
  const parts = summaryParts(last.tally);
  const changes = last.quiet
    ? "already in the folder when the watch began"
    : last.baseline
      ? "baseline recorded"
      : parts.length
        ? parts.join(", ")
        : "no changes";
  const waiting = watch.pending
    ? `, ${watch.pending} ${watch.pending === 1 ? "message" : "messages"} waiting to send`
    : "";
  return `Last complete run ${time(last.at)}, ${hosts}, ${changes}${waiting}`;
}

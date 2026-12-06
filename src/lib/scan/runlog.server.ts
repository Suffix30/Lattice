/**
 * The run log: one line for every scan Lattice started, by you, by the Run panel's Monitor
 * timer or by a scan watch, with the command, where it ran from, and how it ended. When a
 * program asks "was that you, at 02:14?", this answers. It lives in the data folder, is kept
 * to about a quarter of a megabyte with one older copy, and holds no scan results.
 */
import { join } from "node:path";
import { appendLine, dataDir, readLines, rotateIfLarge } from "@/lib/monitor/disk.server";
import type { RunLogEntry } from "@/lib/scan/types";

const RUNLOG_MAX = 256 * 1024;
const path = () => join(dataDir(), "runlog.jsonl");

type EndLine = Pick<RunLogEntry, "id" | "endedAt" | "result" | "reason" | "events">;

const text = (v: unknown, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * Writes go one after another, in the order they were asked for: a scan that ends at once
 * must not have its end written ahead of its start. A failed write never stops a scan.
 */
let chain: Promise<void> = Promise.resolve();
function inOrder(write: () => Promise<void>): Promise<void> {
  chain = chain.then(write).catch((e) => {
    console.error("[lattice] the run log could not be written:", e);
  });
  return chain;
}

export function logStart(entry: RunLogEntry): Promise<void> {
  return inOrder(async () => {
    await rotateIfLarge(path(), RUNLOG_MAX).catch(() => undefined);
    await appendLine(path(), { event: "start", ...entry });
  });
}

export function logEnd(end: EndLine): Promise<void> {
  return inOrder(() => appendLine(path(), { event: "end", ...end }));
}

/**
 * The scans in the log, newest first. A scan with a start and no end that is not running now
 * was cut off when Lattice stopped, and is shown as interrupted.
 */
export async function readRunLog(running: Set<string>, limit = 100): Promise<RunLogEntry[]> {
  const lines = await readLines<Record<string, unknown>>(path()).catch(
    () => [] as Record<string, unknown>[],
  );
  const byId = new Map<string, RunLogEntry>();
  for (const l of lines) {
    if (!l || typeof l.id !== "string") continue;
    if (l.event === "start") {
      const engine = l.engine === "nmap" || l.engine === "bbot" ? l.engine : "builtin";
      const by = l.by === "monitor" || l.by === "watch" || l.by === "ai" ? l.by : "you";
      byId.set(l.id, {
        id: text(l.id, 60),
        startedAt: num(l.startedAt) ?? 0,
        by,
        watch: l.watch ? text(l.watch, 80) : undefined,
        engine,
        command: text(l.command, 1200),
        location: text(l.location, 80),
        from: text(l.from, 400),
        target: text(l.target, 400),
        result: "running",
      });
    } else if (l.event === "end") {
      const entry = byId.get(l.id);
      if (!entry) continue;
      const result = l.result;
      entry.result =
        result === "done" || result === "failed" || result === "stopped" ? result : "interrupted";
      entry.endedAt = num(l.endedAt);
      entry.reason = l.reason ? text(l.reason, 300) : undefined;
      entry.events = num(l.events);
    }
  }
  const all = [...byId.values()];
  for (const e of all) if (e.result === "running" && !running.has(e.id)) e.result = "interrupted";
  return all.sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
}

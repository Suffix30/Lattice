import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Eye, RefreshCw } from "lucide-react";
import { getMonitor, getWatchRuns, seedWatchFrom } from "@/lib/monitor/api";
import { heartbeat } from "@/lib/monitor/heartbeat";
import { summaryParts } from "@/lib/monitor/webhook";
import type { MonitorView, RunRecord, WatchView } from "@/lib/monitor/watches.server";
import { ChangeList, UnreadBadge } from "@/components/lattice/ChangeList";
import { Rhythm } from "@/components/lattice/Rhythm";
import { KeyNotice } from "@/components/lattice/KeyNotice";
import { WebhookSettings } from "@/components/lattice/WebhookSettings";
import { ScanWatches } from "@/components/lattice/ScanWatches";
import { isKeyRefusal } from "@/lib/auth/key";

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const stamp = (ms: number) =>
  new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const input =
  "h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent";

function runLine(run: RunRecord): string {
  if (run.seed) return "Starting point";
  if (run.baseline) return "Baseline";
  if (run.quiet) return "Earlier run";
  const parts = summaryParts(run.tally);
  return parts.length ? parts.join(" · ") : "No changes";
}

/**
 * The watches the background monitor is keeping an eye on, each with a heartbeat line, and
 * the runs it has compared. Read-only: watches are set up by hand (see the README), and
 * clicking a run draws it on the map.
 */
export function WatchesPanel({
  active,
  onDraw,
  onUnread,
}: {
  /** The Changes panel is open: keep the list fresh. */
  active: boolean;
  /** Told how many changes are unread over every watch, whenever the list is read. */
  onUnread?: (count: number) => void;
  /** Draw a run on the map; says why not when it can't. */
  onDraw: (
    watch: Pick<WatchView, "id" | "name">,
    run: RunRecord,
    before: RunRecord | undefined,
  ) => Promise<string | null>;
}) {
  const [view, setView] = useState<MonitorView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const openRef = useRef<string | null>(null);
  openRef.current = open;

  const refresh = useCallback(async () => {
    try {
      const next = await getMonitor({ data: {} });
      setView(next);
      onUnread?.(next.unread);
      setProblem(null);
      const id = openRef.current;
      if (id && next.watches.some((w) => w.id === id)) {
        setRuns(await getWatchRuns({ data: { watch: id } }));
      }
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Couldn't reach the monitor.");
    }
  }, [onUnread]);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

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

  async function seed(watch: WatchView) {
    setBusy(watch.id);
    setNote(null);
    try {
      const done = await seedWatchFrom({ data: { watch: watch.id, path } });
      setNote(
        `Started from that file: ${done.hosts} hosts, ${done.ports} open ports. The next run is compared with it.`,
      );
      setPath("");
      await refresh();
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Couldn't use that file.");
    } finally {
      setBusy(null);
    }
  }

  if (problem && isKeyRefusal(problem)) {
    return (
      <section className="grid gap-2 border-t border-line pt-4" aria-label="Watches">
        <h3 className="flex items-center gap-2 text-[11px] tracking-widest text-muted uppercase">
          <Eye className="size-3.5" /> Watches
        </h3>
        <KeyNotice onKey={() => void refresh()} />
      </section>
    );
  }

  if (!view) {
    return problem ? <p className="text-xs text-pretty text-muted">{problem}</p> : null;
  }

  const watching = view.watches.length + view.scans.length;
  return (
    <section className="grid gap-2 border-t border-line pt-4 text-xs" aria-label="Watches">
      <h3 className="flex items-center justify-between text-[11px] tracking-widest text-muted uppercase">
        <span className="inline-flex items-center gap-2">
          <Eye className="size-3.5" /> Watches
        </span>
        <button
          type="button"
          onClick={() => void refresh()}
          aria-label="Refresh watches"
          className="grid size-7 place-items-center rounded-full hover:bg-surface-2"
        >
          <RefreshCw className="size-3.5" />
        </button>
      </h3>
      {view.problems.map((p) => (
        <p key={p} className="text-pretty text-fg">
          {p}
        </p>
      ))}
      <ScanWatches scans={view.scans} onDraw={onDraw} onChanged={() => void refresh()} />
      {view.watches.length === 0 ? null : (
        <ul className="grid gap-2">
          {view.watches.map((w) => (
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
                    style={{ background: w.state === "error" ? "#ff6b6b" : "#5ee6a0" }}
                  />
                  <span className="truncate">{w.name}</span>
                  <UnreadBadge count={w.unread} />
                </span>
                <span className="text-pretty text-muted">{heartbeat(w, clock)}</span>
                <span className="truncate text-muted">
                  {w.location === "local" ? "This PC" : w.location.replace("wsl:", "WSL · ")} ·{" "}
                  {w.folder}
                </span>
              </button>
              {open === w.id && (
                <div className="grid gap-2 border-t border-line px-3 py-2">
                  <ChangeList watch={w.id} onChanged={() => void refresh()} />
                  <Rhythm watch={w.id} scan={false} />
                  {runs.length === 0 ? (
                    <p className="text-pretty text-muted">No runs yet.</p>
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
                  {w.runs === 0 && w.state !== "error" && (
                    <form
                      className="grid gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void seed(w);
                      }}
                    >
                      <label className="grid gap-1.5">
                        <span className="text-muted">
                          Start from a scan you already have, so the first new run has something to
                          compare with:
                        </span>
                        <input
                          value={path}
                          onChange={(e) => setPath(e.target.value)}
                          placeholder="Path to an existing output.json"
                          aria-label="Path to an existing output.json"
                          autoComplete="off"
                          spellCheck={false}
                          className={input}
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={!path.trim() || busy === w.id}
                        className="h-9 justify-self-start rounded-full border border-line px-3 text-fg hover:border-accent disabled:opacity-50"
                      >
                        {busy === w.id ? "Reading…" : "Use as starting point"}
                      </button>
                    </form>
                  )}
                  {note && <p className="text-pretty text-fg">{note}</p>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {/* Set up once and rarely looked at again: folded under a line that says how things are. */}
      <details className="group grid min-w-0 gap-2">
        <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 text-muted hover:text-fg">
          <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
          <span className="truncate">
            {watching ? `${watching} ${watching === 1 ? "watch" : "watches"}` : "Nothing watched"} ·{" "}
            {view.webhook.active ? "alerts on" : "no webhook"} ·{" "}
            {view.ticking ? "monitor running" : "monitor stopped"}
          </span>
        </summary>
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-3">
          {!watching && (
            <p className="text-pretty text-muted">
              Point Lattice at a folder where your BBOT scans are written, or have it run a scan on
              a timer, and it compares each finished run with everything it has seen, even with this
              page closed. See docs/watches.md in Lattice’s folder for how to set one up.
            </p>
          )}
          <WebhookSettings view={view.webhook} onChanged={() => void refresh()} />
        </div>
      </details>
    </section>
  );
}

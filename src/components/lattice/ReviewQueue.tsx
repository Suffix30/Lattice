import { useRef } from "react";
import { Check, CheckCheck, FileUp } from "lucide-react";
import type { PendingRun } from "@/lib/monitor/review";
import type { Snapshot } from "@/lib/monitor/snapshot";

const stamp = (ms: number) =>
  new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Runs that changed something and are waiting to be reviewed, newest first. Opening one shows
 * its changes below; marking it reviewed takes it off the list. Nothing else changes.
 */
export function ReviewQueue({
  pending,
  shown,
  onOpen,
  onReview,
}: {
  pending: PendingRun[];
  /** The waiting run on show, if any. */
  shown: string | null;
  onOpen: (run: PendingRun) => void;
  onReview: (ids: string[] | "all") => void;
}) {
  if (!pending.length) return null;
  return (
    <section className="grid gap-1.5" aria-label="Runs to review">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] tracking-widest text-muted uppercase">
          {pending.length} {pending.length === 1 ? "run" : "runs"} to review
        </h3>
        {pending.length > 1 && (
          <button
            type="button"
            onClick={() => onReview("all")}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-fg hover:border-accent"
          >
            <CheckCheck className="size-3.5" /> Mark all reviewed
          </button>
        )}
      </div>
      <ul className="grid">
        {pending.map((p) => (
          <li key={p.id} className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onOpen(p)}
              aria-current={p.id === shown ? "true" : undefined}
              className={
                "flex min-h-9 min-w-0 flex-1 flex-col justify-center rounded-lg px-2 py-1.5 text-left hover:bg-surface-2" +
                (p.id === shown ? " bg-surface-2" : "")
              }
            >
              <span className="truncate text-sm text-fg">
                {p.title} · {stamp(p.at)}
              </span>
              <span className="truncate text-muted">{p.summary}</span>
            </button>
            <button
              type="button"
              onClick={() => onReview([p.id])}
              aria-label={`Mark reviewed: ${p.title}, ${stamp(p.at)}`}
              className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-surface-2"
            >
              <Check className="size-4" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Compare the map on screen with an earlier run of the same history, or with any scan file.
 */
export function CompareWith({
  runs,
  onRun,
  onFile,
}: {
  /** Earlier runs of this history, oldest first. */
  runs: Snapshot[];
  onRun: (run: Snapshot) => void;
  onFile: (file: File) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <section className="grid gap-1.5" aria-label="Compare with">
      <h3 className="text-[11px] tracking-widest text-muted uppercase">Compare the map with</h3>
      <div className="flex flex-wrap items-center gap-2">
        {runs.length > 0 && (
          <select
            aria-label="An earlier run"
            value=""
            onChange={(e) => {
              const run = runs.find((r) => String(r.at) === e.target.value);
              if (run) onRun(run);
            }}
            className="h-8 max-w-full min-w-0 rounded-full border border-line bg-surface px-3 text-fg"
          >
            <option value="">An earlier run…</option>
            {[...runs].reverse().map((r) => (
              <option key={r.at} value={String(r.at)}>
                {stamp(r.at)} · {Object.keys(r.hosts).length} hosts
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-fg hover:border-accent"
        >
          <FileUp className="size-3.5" /> A scan file…
        </button>
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) onFile(file);
          }}
        />
      </div>
    </section>
  );
}

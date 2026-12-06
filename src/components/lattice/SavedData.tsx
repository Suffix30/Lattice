/**
 * What Lattice keeps in this browser: each scan history with its size and a Delete button,
 * the sets of names and marks, and one file to download as a backup and restore later.
 */
import { useRef, useState } from "react";
import { Download, Trash2, Upload } from "lucide-react";
import {
  backupCounts,
  backupFileName,
  makeBackup,
  readBackup,
  restoreBackup,
  savedData,
  sizeLabel,
  type Backup,
  type BackupCounts,
} from "@/lib/backup";

const when = (at: number) =>
  at
    ? new Date(at).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function countsLine(c: BackupCounts): string {
  return [
    n(c.sets, "set", "sets"),
    n(c.names, "name", "names"),
    n(c.marks, "scope mark", "scope marks"),
    n(c.rules, "scope rule", "scope rules"),
    n(c.notes, "status or note", "statuses and notes"),
    `${n(c.histories, "history", "histories")} (${n(c.runs, "run", "runs")})`,
    n(c.review, "run to review", "runs to review"),
    n(c.queries, "saved search", "saved searches"),
  ].join(" · ");
}

export function SavedData({
  onDeleteHistory,
  onRestored,
}: {
  /** Forget one history (and its runs waiting for review). */
  onDeleteHistory: (key: string) => void;
  /** A backup was put back: load everything again. */
  onRestored: () => void;
}) {
  const [, setTick] = useState(0);
  const refresh = () => setTick((n) => n + 1);
  const data = savedData();
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{ backup: Backup; name: string } | null>(
    null,
  );
  const [note, setNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const download = () => {
    const backup = makeBackup();
    const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = backupFileName();
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNote(`Saved ${a.download}: ${countsLine(backupCounts(backup))}.`);
  };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    const r = readBackup(await file.text());
    if (!r.ok) {
      setPendingRestore(null);
      setNote(r.error);
      return;
    }
    setNote(null);
    setPendingRestore({ backup: r.backup, name: file.name });
  };

  return (
    <section
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-t border-line pt-4"
      aria-label="Saved in this browser"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[11px] tracking-widest text-muted uppercase">Saved in this browser</h3>
        <span className="text-muted tabular-nums">about {sizeLabel(data.total)}</span>
      </div>
      <p className="text-pretty text-muted">
        Names, scope, statuses, notes and every scan history live only in this browser. Clearing
        site data loses them: keep a backup.
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={download}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs text-fg hover:border-accent"
        >
          <Download className="size-3.5" /> Download a backup
        </button>
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs text-fg hover:border-accent"
        >
          <Upload className="size-3.5" /> Restore a backup
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          aria-label="Backup file to restore"
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {pendingRestore && (
        <div className="grid gap-2 rounded-xl border border-accent p-3" role="alert">
          <p className="text-fg">
            {pendingRestore.name}
            {pendingRestore.backup.at ? `, saved ${when(pendingRestore.backup.at)}` : ""}:{" "}
            {countsLine(backupCounts(pendingRestore.backup))}.
          </p>
          <p className="text-muted">
            Restoring replaces every set, history, run to review and saved search in this browser.
            Download a backup of what is here first if you may want it back.
          </p>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => {
                const ok = restoreBackup(pendingRestore.backup);
                setPendingRestore(null);
                setNote(
                  ok
                    ? "Restored."
                    : "Restored what fitted: the browser's storage for Lattice is full, so the oldest runs were left out.",
                );
                onRestored();
                refresh();
              }}
              className="h-8 rounded-full border border-accent bg-accent px-3 text-xs text-accent-ink"
            >
              Replace with this backup
            </button>
            <button
              type="button"
              onClick={() => setPendingRestore(null)}
              className="h-8 rounded-full border border-line px-3 text-xs text-fg hover:border-accent"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {note && <p className="text-pretty text-muted">{note}</p>}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        <h4 className="text-[11px] text-muted">
          Scan histories · {data.histories.length}
          {data.review.runs ? ` · ${data.review.runs} runs to review` : ""}
        </h4>
        {data.histories.length === 0 && (
          <p className="text-muted">
            None yet. A finished scan is kept here to compare with the next.
          </p>
        )}
        <ul className="grid grid-cols-[minmax(0,1fr)]">
          {data.histories.map((h) => (
            <li
              key={h.key}
              className="flex items-center justify-between gap-2 border-t border-line py-1.5"
            >
              <span className="min-w-0">
                <span className="block truncate text-fg" title={h.key}>
                  {h.title}
                </span>
                <span className="block text-muted tabular-nums">
                  {h.runs} {h.runs === 1 ? "run" : "runs"} · last {when(h.last)} ·{" "}
                  {sizeLabel(h.size)}
                </span>
              </span>
              {confirmKey === h.key ? (
                <span className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteHistory(h.key);
                      setConfirmKey(null);
                      refresh();
                    }}
                    className="h-7 rounded-full border border-accent px-2.5 text-[11px] text-fg"
                  >
                    Delete {h.runs} {h.runs === 1 ? "run" : "runs"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmKey(null)}
                    className="h-7 rounded-full border border-line px-2.5 text-[11px] text-muted hover:text-fg"
                  >
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`Delete the history ${h.title}`}
                  onClick={() => setConfirmKey(h.key)}
                  className="grid size-7 shrink-0 place-items-center rounded-full text-muted hover:text-fg"
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        <h4 className="text-[11px] text-muted">Sets of names and marks · {data.sets.length}</h4>
        <ul className="grid grid-cols-[minmax(0,1fr)]">
          {data.sets.map((s) => (
            <li
              key={s.name}
              className="flex items-baseline justify-between gap-2 border-t border-line py-1.5"
            >
              <span className="min-w-0 truncate text-fg">{s.name}</span>
              <span className="shrink-0 text-muted tabular-nums">
                {s.names} names · {s.marks} marks · {s.notes} notes · {sizeLabel(s.size)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

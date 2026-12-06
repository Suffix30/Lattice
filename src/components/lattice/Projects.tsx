/**
 * Projects on disk: a folder per engagement in Lattice's data folder. While one is open, each
 * scan you open or run is kept there as the scanner wrote it, and its names, scope, statuses,
 * notes and history are saved there as they change.
 */
import { useEffect, useState } from "react";
import { FolderOpen, FolderPlus, X } from "lucide-react";
import { getProject, getProjectRun, getProjects, newProject } from "@/lib/project/api";
import type { ProjectInfo, ProjectRun, ProjectSummary } from "@/lib/project/projects.server";
import { readProjectState, type ActiveProject, type ProjectState } from "@/lib/project/state";

const when = (at: number) =>
  at
    ? new Date(at).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const message = (e: unknown) =>
  e instanceof Error ? e.message : "Lattice couldn't reach its server.";

export function Projects({
  active,
  status,
  runsChanged,
  onOpen,
  onClose,
  onLoadRun,
}: {
  active: ActiveProject | null;
  /** What happened last: saved, kept a run, or why not. */
  status: string | null;
  /** Bumped when a run was kept, to list it. */
  runsChanged: number;
  onOpen: (project: ProjectInfo, state: ProjectState | null) => void;
  onClose: () => void;
  /** Draw a kept run. False when there was nothing to draw. */
  onLoadRun: (text: string, run: ProjectRun) => boolean;
}) {
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const [runs, setRuns] = useState<ProjectRun[]>([]);
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const activeId = active?.id;

  useEffect(() => {
    getProjects({ data: {} })
      .then(setList)
      .catch((e) => {
        setList([]);
        setNote(message(e));
      });
  }, [activeId, runsChanged]);

  useEffect(() => {
    if (!activeId) {
      setRuns([]);
      return;
    }
    getProject({ data: { id: activeId } })
      .then((p) => setRuns(p.runs))
      .catch((e) => setNote(message(e)));
  }, [activeId, runsChanged]);

  async function open(id: string) {
    setBusy(true);
    setNote(null);
    try {
      const p = await getProject({ data: { id } });
      const r = readProjectState(p.state);
      if (!r.ok) {
        setNote(r.error);
        return;
      }
      onOpen(p.project, r.state);
      setRuns(p.runs);
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    if (!name.trim()) return;
    setBusy(true);
    setNote(null);
    try {
      const p = await newProject({ data: { name } });
      setName("");
      onOpen(p, null);
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  }

  async function load(run: ProjectRun) {
    if (!active) return;
    setNote(null);
    try {
      const text = await getProjectRun({ data: { id: active.id, run: run.id } });
      if (!onLoadRun(text, run)) setNote(`There was nothing to draw in ${run.name}.`);
    } catch (e) {
      setNote(message(e));
    }
  }

  const others = (list ?? []).filter((p) => p.id !== active?.id);

  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3" aria-label="Projects on disk">
      <h3 className="text-[11px] tracking-widest text-muted uppercase">Projects on disk</h3>
      <p className="text-pretty text-muted">
        A project is a folder in Lattice's data folder. While one is open, each scan you open or run
        is kept there as the scanner wrote it, with the names, scope, statuses, notes and history of
        the set named after it.
      </p>
      {active ? (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 rounded-xl border border-accent p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0">
              <span className="block truncate text-fg">{active.name}</span>
              <span className="block text-muted tabular-nums">
                {runs.length} {runs.length === 1 ? "scan" : "scans"} kept · {active.keys.length}{" "}
                {active.keys.length === 1 ? "history" : "histories"}
              </span>
            </span>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line px-3 text-xs text-fg hover:border-accent"
            >
              <X className="size-3.5" /> Close project
            </button>
          </div>
          {status && <p className="text-pretty text-muted">{status}</p>}
          {runs.length > 0 && (
            <ul className="grid grid-cols-[minmax(0,1fr)]">
              {[...runs].reverse().map((r) => (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-2 border-t border-line py-1.5"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-fg">{r.name}</span>
                    <span className="block text-muted tabular-nums">
                      {when(r.at)} · {size(r.size)}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void load(r)}
                    className="h-7 shrink-0 rounded-full border border-line px-2.5 text-[11px] text-fg hover:border-accent"
                  >
                    Draw
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="text-muted">No project is open: scans stay in this browser only.</p>
      )}
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          placeholder="New project name"
          aria-label="New project name"
          className="h-8 min-w-0 flex-1 rounded-full border border-line bg-bg px-3 text-xs text-fg"
        />
        <button
          type="submit"
          disabled={busy || !name.trim()}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line px-3 text-xs text-fg hover:border-accent disabled:opacity-50"
        >
          <FolderPlus className="size-3.5" /> Create
        </button>
      </form>
      {note && (
        <p role="alert" className="text-pretty text-fg">
          {note}
        </p>
      )}
      {others.length > 0 && (
        <ul className="grid grid-cols-[minmax(0,1fr)]">
          {others.map((p) => (
            <li
              key={p.id}
              className="flex items-center justify-between gap-2 border-t border-line py-1.5"
            >
              <span className="min-w-0">
                <span className="block truncate text-fg">{p.name}</span>
                <span className="block text-muted tabular-nums">
                  {p.runs} {p.runs === 1 ? "scan" : "scans"} · last {when(p.updated || p.created)}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void open(p.id)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-line px-2.5 text-[11px] text-fg hover:border-accent disabled:opacity-50"
              >
                <FolderOpen className="size-3.5" /> Open
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import { ChevronRight, FileUp, Layers, Loader2, Radio, Square } from "lucide-react";
import type { MapMeta } from "@/components/lattice/RunTab";
import type { FollowState } from "@/components/lattice/useFollow";
import { getRunnerInfo, listRecent } from "@/lib/scan/api";
import type { RecentScan, RunnerInfo } from "@/lib/scan/types";
import { KeyNotice } from "@/components/lattice/KeyNotice";
import { isKeyRefusal } from "@/lib/auth/key";
import { isRecord, readJson, writeJson } from "@/lib/storage";

/** Matches the BBOT reader's 64M-character cap. A bigger, growing file can be followed. */
const MAX_FILE_BYTES = 64_000_000;

export function ImportSection({
  draft,
  onDraft,
  note,
  onNote,
  onMap,
  onAdd,
  follow,
  onFollow,
  onStopFollow,
}: {
  draft: string;
  onDraft: (text: string) => void;
  note: string | null;
  onNote: (note: string | null) => void;
  /** Parse and draw text. Returns false when nothing could be drawn. */
  onMap: (text: string, meta?: MapMeta) => boolean;
  /** Layer text onto the map on screen. Missing when the map is empty. */
  onAdd?: (text: string) => boolean;
  follow: FollowState | null;
  onFollow: (location: string, path: string) => void;
  onStopFollow: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLInputElement>(null);

  function openFile(file: File | undefined, add = false) {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      onNote("That file is too large to draw. Export a smaller run first.");
      return;
    }
    file
      .text()
      .then((text) => {
        const drawn = add && onAdd ? onAdd(text) : onMap(text);
        if (drawn && !add) onDraft(text.length > 200_000 ? text.slice(0, 200_000) : text);
      })
      .catch(() => onNote("Lattice couldn't read that file. Try pasting its contents instead."));
  }

  return (
    <form
      className="grid gap-3 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        onMap(draft);
      }}
    >
      <details className="group min-w-0 text-pretty text-muted">
        <summary className="flex cursor-pointer list-none items-start gap-2 hover:text-fg">
          <span>
            Open or paste a scan or an export: Lattice works out what it is.{" "}
            <span className="text-fg underline decoration-line underline-offset-2">Formats</span>
          </span>
        </summary>
        <p className="mt-2">
          BBOT <span className="text-fg">output.json</span>, nmap or masscan XML (
          <span className="text-fg">-oX</span>), httpx, nuclei or naabu JSON lines, a{" "}
          <span className="text-fg">Shodan</span> / <span className="text-fg">Censys</span> export,
          a <span className="text-fg">list of IP addresses</span> (one per line), or a list of
          names, <span className="text-fg">host:port</span> pairs and URLs from a tool such as
          subfinder, naabu or httpx. A network goes on the graph, internet hosts on the map. A plain
          IP list is placed offline, on your machine, with no API key.
        </p>
      </details>

      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          openFile(e.dataTransfer.files?.[0]);
        }}
        className="grid place-items-center gap-1 rounded-xl border border-dashed border-line px-3 py-5 text-muted hover:border-accent hover:text-fg"
      >
        <FileUp className="size-5" />
        <span className="text-sm text-fg">Open a file</span>
        <span>or drop one here</span>
      </button>
      {onAdd && (
        <button
          type="button"
          onClick={() => addRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            openFile(e.dataTransfer.files?.[0], true);
          }}
          className="inline-flex h-9 items-center gap-2 justify-self-start rounded-full border border-line px-3 text-fg hover:border-accent"
        >
          <Layers className="size-3.5" /> Add a file to this map
        </button>
      )}

      <label className="grid gap-1.5">
        <span className="text-muted">Or paste it</span>
        <textarea
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          spellCheck={false}
          aria-label="BBOT JSON events or nmap XML"
          className="h-40 w-full resize-y rounded-xl border border-line bg-bg px-3 py-2 font-sans text-xs text-fg outline-none focus-visible:border-accent"
        />
      </label>
      {note && <p className="text-pretty text-muted">{note}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={!draft.trim()}
          className="h-11 rounded-full bg-accent px-5 text-sm text-accent-ink disabled:opacity-50"
        >
          Map it
        </button>
        {onAdd && (
          <button
            type="button"
            disabled={!draft.trim()}
            onClick={() => onAdd(draft)}
            className="h-11 rounded-full border border-line px-4 text-sm text-fg hover:border-accent disabled:opacity-50"
          >
            Add to this map
          </button>
        )}
      </div>

      <FollowFile follow={follow} onFollow={onFollow} onStop={onStopFollow} />

      <input
        ref={fileRef}
        type="file"
        accept=".json,.ndjson,.txt,.xml,.csv,application/json,text/xml,application/xml,text/csv"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          openFile(file);
        }}
      />
      <input
        ref={addRef}
        type="file"
        accept=".json,.ndjson,.txt,.xml,.csv,application/json,text/xml,application/xml,text/csv"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          openFile(file, true);
        }}
      />
    </form>
  );
}

const LS_FOLLOW = "lattice.follow";
type SavedFollow = { path?: string; location?: string };
const isSavedFollow = (v: unknown): v is SavedFollow =>
  isRecord(v) &&
  (v.path === undefined || typeof v.path === "string") &&
  (v.location === undefined || typeof v.location === "string");

/** A POSIX path (/home/…, ~/…) on a Windows PC most likely lives inside WSL. */
function looksPosix(path: string): boolean {
  const p = path.trim();
  return (p.startsWith("/") || p.startsWith("~")) && !p.startsWith("//");
}

/** How long ago, in a few words. */
function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129_600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Follow a file: point at a BBOT output.json another program is still writing (a scan in
 * a terminal or a container) and draw it as it grows. Lattice's own server reads the file,
 * on this PC or inside a WSL distro; nothing leaves the machine.
 */
function FollowFile({
  follow,
  onFollow,
  onStop,
}: {
  follow: FollowState | null;
  onFollow: (location: string, path: string) => void;
  onStop: () => void;
}) {
  const [info, setInfo] = useState<RunnerInfo | null>(null);
  const [path, setPath] = useState("");
  const [location, setLocation] = useState("local");
  const [, setTick] = useState(0);
  const [unfolded, setUnfolded] = useState(false);
  const active = follow?.status === "starting" || follow?.status === "following";

  const [asked, setAsked] = useState(0);
  /** BBOT's recent scans at the chosen location, and why there are none to show. */
  const [recent, setRecent] = useState<RecentScan[]>([]);
  const [recentNote, setRecentNote] = useState<string | null>(null);
  const [recentAsked, setRecentAsked] = useState(0);

  useEffect(() => {
    // Nothing saved, a wrong shape, or storage off: start empty.
    const saved = readJson(LS_FOLLOW, isSavedFollow, null);
    if (saved?.path) setPath(saved.path);
    if (saved?.location) setLocation(saved.location);
    let gone = false;
    getRunnerInfo({ data: {} })
      .then((next) => {
        if (!gone) setInfo(next);
      })
      .catch((err: unknown) => {
        if (!gone)
          setInfo({ enabled: false, reason: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      gone = true;
    };
  }, [asked]);

  const ready = Boolean(info?.enabled);
  const askAt = active && follow ? follow.location : location;
  useEffect(() => {
    if (!ready || active) return;
    let gone = false;
    listRecent({ data: { location: askAt } })
      .then((list) => {
        if (gone) return;
        setRecent(list);
        setRecentNote(null);
      })
      .catch((err: unknown) => {
        if (gone) return;
        setRecent([]);
        setRecentNote(err instanceof Error ? err.message : String(err));
      });
    return () => {
      gone = true;
    };
  }, [ready, active, askAt, recentAsked]);

  // Keep "last new events 3s ago" current while following.
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const places = info?.enabled
    ? info.locations.filter((l) => l.kind === "local" || l.kind === "wsl")
    : [];
  const shownLocation = active && follow ? follow.location : location;

  function changePath(next: string) {
    setPath(next);
    // On Windows, a /home/… or ~/… path is almost always inside WSL: pick a distro for it.
    if (info?.enabled && info.os === "windows" && location === "local" && looksPosix(next)) {
      const wsl = places.filter((l) => l.kind === "wsl");
      const distro = wsl.find((l) => l.state === "running") ?? wsl[0];
      if (distro) setLocation(distro.id);
    }
  }

  function begin() {
    const clean = path.trim();
    if (!clean || !info?.enabled) return;
    // Private windows can refuse storage; following still works.
    writeJson(LS_FOLLOW, { path: clean, location });
    onFollow(location, clean);
  }

  const since = follow?.grewAt
    ? Math.max(0, Math.round((Date.now() - follow.grewAt) / 1000))
    : null;

  return (
    // Folded until wanted; open on its own while a file is being followed.
    <details
      className="group min-w-0 rounded-xl border border-line p-3"
      open={unfolded || Boolean(follow)}
      onToggle={(e) => setUnfolded(e.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2">
        <Radio className={"size-4" + (active ? " animate-pulse text-accent" : " text-muted")} />
        <span className="text-sm text-fg">Follow a file</span>
        <span className="text-muted">for a BBOT scan still running elsewhere</span>
        <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted transition-transform group-open:rotate-90" />
      </summary>
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
        <p className="text-pretty text-muted">
          For a BBOT scan running elsewhere, in a terminal or a container: point at its{" "}
          <span className="text-fg">output.json</span> and new events are added to the map as BBOT
          writes them. Lattice reads the file on this PC or inside WSL; nothing leaves the machine.
        </p>
        {info && !info.enabled ? (
          isKeyRefusal(info.reason) ? (
            <KeyNotice onKey={() => setAsked((n) => n + 1)} />
          ) : (
            <p className="text-pretty text-fg">{info.reason}</p>
          )
        ) : (
          <>
            <input
              value={active && follow ? follow.path : path}
              onChange={(e) => changePath(e.target.value)}
              onKeyDown={(e) => {
                // This sits inside the paste form; Enter follows instead of mapping the paste.
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (!active) begin();
                }
              }}
              disabled={active}
              spellCheck={false}
              placeholder="~/scans/my_scan/output.json"
              aria-label="Path to a BBOT output.json"
              className="h-10 w-full rounded-xl border border-line bg-bg px-3 text-xs text-fg outline-none focus-visible:border-accent disabled:opacity-60"
            />
            {!active && (
              <label className="flex items-center gap-1.5 text-muted">
                Recent scans
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) changePath(e.target.value);
                  }}
                  onFocus={() => setRecentAsked((n) => n + 1)}
                  aria-label="Recent BBOT scans"
                  className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 text-xs text-fg outline-none focus-visible:border-accent"
                >
                  <option value="">
                    {recent.length ? "Pick a scan to fill the path" : "None found in ~/.bbot/scans"}
                  </option>
                  {recent.map((r) => (
                    <option key={r.path} value={r.path}>
                      {r.name} · {bytes(r.size)} · {ago(r.mtime)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!active && recentNote && <p className="text-pretty text-muted">{recentNote}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-muted">
                on
                <select
                  value={shownLocation}
                  onChange={(e) => setLocation(e.target.value)}
                  disabled={active || !info}
                  aria-label="Where the file is"
                  className="h-9 rounded-lg border border-line bg-bg px-2 text-xs text-fg outline-none focus-visible:border-accent"
                >
                  {(places.length ? places : [{ id: "local", label: "This PC" }]).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </label>
              {active ? (
                <button
                  type="button"
                  onClick={onStop}
                  className="inline-flex h-9 items-center gap-2 rounded-full bg-accent px-4 text-xs text-accent-ink"
                >
                  <Square className="size-3" /> Stop following
                </button>
              ) : (
                <button
                  type="button"
                  onClick={begin}
                  disabled={!path.trim() || !info?.enabled}
                  className="h-9 rounded-full bg-accent px-4 text-xs text-accent-ink disabled:opacity-50"
                >
                  Follow
                </button>
              )}
            </div>
          </>
        )}
        {follow && (
          <div className="text-pretty text-muted tabular-nums" aria-live="polite">
            {follow.status === "starting" && (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="size-3 animate-spin" /> Opening {follow.path}…
              </span>
            )}
            {follow.status === "following" &&
              `Following · ${bytes(follow.read)} read` +
                (since != null
                  ? ` · last new events ${since < 2 ? "just now" : `${since}s ago`}`
                  : "")}
            {follow.status === "stopped" && `Stopped following · ${bytes(follow.read)} read`}
            {follow.status === "error" && "Couldn't follow that file."}
            {follow.note && <p className="text-fg">{follow.note}</p>}
          </div>
        )}
      </div>
    </details>
  );
}

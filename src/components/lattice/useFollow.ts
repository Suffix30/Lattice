import { useCallback, useEffect, useRef, useState } from "react";
import { tailFile } from "@/lib/scan/api";
import type { MapMeta } from "@/components/lattice/RunTab";

/** How a live source hands new text to the map. */
export type LiveOpts = {
  /** Shown before the parse note, for example "Following output.json". */
  label: string;
  meta?: MapMeta;
  /** Start over: the first read, or a file that was replaced. */
  reset?: boolean;
  /** Draw this source now, in place of whatever is on the map (a click, not a timer). */
  takeOver?: boolean;
  /** More of a backlog is coming right away: gather this, draw once it's all in. */
  hold?: boolean;
};

/** See LatticeApp's liveText: on the map, queued behind another live source, or turned off. */
export type LiveResult = "live" | "waiting" | "off";

export type FollowState = {
  location: string;
  path: string;
  status: "starting" | "following" | "stopped" | "error";
  /** Bytes read so far and the file's size at the last read. */
  read: number;
  size: number;
  /** When new lines last arrived. */
  grewAt?: number;
  checkedAt?: number;
  note?: string;
};

const EVERY_MS = 2000;
const RETRY_MS = 5000;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The scan's folder name (BBOT writes <scan name>/output.json), else the file's name. */
function scanName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const file = parts.at(-1) ?? path;
  return /^output\.(json|jsonl|ndjson)$/i.test(file) && parts.length > 1 ? parts.at(-2)! : file;
}

/**
 * Follow a BBOT output.json that another program is still writing: read what's new every
 * couple of seconds and add it to the map. Lives with the app, so it keeps going while the
 * Import panel is closed.
 */
export function useFollow(
  onLive: (id: string, text: string, opts: LiveOpts) => LiveResult,
  onEnd: (id: string) => void,
) {
  const [state, setState] = useState<FollowState | null>(null);
  const runRef = useRef(0);
  const idRef = useRef<string | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const liveRef = useRef(onLive);
  const endRef = useRef(onEnd);
  liveRef.current = onLive;
  endRef.current = onEnd;

  const halt = useCallback(() => {
    runRef.current += 1;
    window.clearTimeout(timerRef.current);
  }, []);

  useEffect(() => halt, [halt]);

  const start = useCallback(
    (location: string, rawPath: string) => {
      halt();
      if (idRef.current) endRef.current(idRef.current);
      const path = rawPath.trim().replace(/^["']|["']$/g, "");
      const run = runRef.current;
      const id = `follow:${location}:${path}`;
      idRef.current = id;
      const name = scanName(path);
      const meta: MapMeta = { title: name, kicker: `BBOT · following ${path}` };
      const label = `Following ${name}`;
      let offset = 0;
      let skip = false;
      let first = true;
      setState({ location, path, status: "starting", read: 0, size: 0 });

      const tick = async () => {
        if (runRef.current !== run) return;
        try {
          const res = await tailFile({ data: { location, path, offset, skip } });
          if (runRef.current !== run) return;
          // More of a backlog is waiting only when the read came back full. An unfinished
          // last line also leaves the offset short of the size, and must not count.
          const behind = res.more;
          const shown = liveRef.current(id, res.text, {
            label,
            meta,
            reset: first || res.reset,
            takeOver: first,
            hold: behind,
          });
          first = false;
          offset = res.offset;
          skip = res.skip;
          if (shown === "off") {
            halt();
            setState((cur) =>
              cur ? { ...cur, status: "stopped", note: "Stopped: another map was loaded." } : cur,
            );
            return;
          }
          const now = Date.now();
          setState((cur) =>
            cur
              ? {
                  ...cur,
                  status: "following",
                  read: res.offset,
                  size: res.size,
                  checkedAt: now,
                  grewAt: res.text || res.reset ? now : cur.grewAt,
                  note:
                    res.reset && cur.read ? "The file was replaced; reading it again." : undefined,
                }
              : cur,
          );
          // Catch up on a big backlog quickly, then settle into the regular check.
          timerRef.current = window.setTimeout(tick, behind ? 30 : EVERY_MS);
        } catch (err) {
          if (runRef.current !== run) return;
          if (first) {
            halt();
            idRef.current = null;
            setState((cur) => (cur ? { ...cur, status: "error", note: message(err) } : cur));
            return;
          }
          // The file may be mid-rotation or WSL busy: say so and keep trying.
          setState((cur) => (cur ? { ...cur, note: message(err) } : cur));
          timerRef.current = window.setTimeout(tick, RETRY_MS);
        }
      };
      void tick();
    },
    [halt],
  );

  /** The Stop button: stop reading and leave the map as it is. */
  const stop = useCallback(() => {
    halt();
    if (idRef.current) endRef.current(idRef.current);
    idRef.current = null;
    setState((cur) => (cur ? { ...cur, status: "stopped", note: undefined } : cur));
  }, [halt]);

  /** Another map was loaded: stop following, without touching that map. */
  const release = useCallback(() => {
    if (!idRef.current) return;
    halt();
    idRef.current = null;
    setState((cur) =>
      cur && cur.status !== "stopped" && cur.status !== "error"
        ? { ...cur, status: "stopped", note: "Stopped: another map was loaded." }
        : cur,
    );
  }, [halt]);

  return { state, start, stop, release };
}

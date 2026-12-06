import { useEffect, useRef, useState } from "react";
import { ChevronDown, History, Pause, Play, X } from "lucide-react";
import { countLine, playIndex, type Counts } from "@/lib/monitor/timeline";

const when = (ms: number) =>
  new Date(ms).toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * A slider over a history's runs, with a play button. Moving it shows the target as it was
 * at that run; play steps through the runs so a month goes by in about ten seconds. The
 * slider is a native range input, so the arrow keys, Home and End work and it has a label.
 * Until it is opened it is one small History button, so it doesn't take room from the map.
 */
export function TimeSlider({
  name,
  runs,
  index,
  counts,
  onIndex,
  onClose,
}: {
  name: string;
  /** Run times, oldest first. */
  runs: number[];
  index: number;
  counts: Counts;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [open, setOpen] = useState(false);
  const last = runs.length - 1;
  const indexRef = useRef(index);
  indexRef.current = index;
  const onIndexRef = useRef(onIndex);
  onIndexRef.current = onIndex;

  useEffect(() => {
    if (!playing) return;
    const from = indexRef.current;
    const t0 = performance.now();
    let shown = from;
    let raf = 0;
    const tick = (now: number) => {
      const next = playIndex(now - t0, from, runs.length);
      if (next !== shown) {
        shown = next;
        onIndexRef.current(next);
      }
      if (next >= runs.length - 1) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, runs.length]);

  function toggle() {
    if (playing) {
      setPlaying(false);
      return;
    }
    // Playing from the end starts again from the first run.
    if (index >= last) onIndex(0);
    setPlaying(true);
  }

  const date = when(runs[index]);
  const line = countLine(counts);
  const close = (
    <button
      type="button"
      onClick={onClose}
      aria-label="Close the history and show everything"
      title="Close the history and show everything"
      className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
    >
      <X className="size-4" />
    </button>
  );
  if (!open) {
    return (
      <div
        role="group"
        aria-label={`History of ${name}`}
        className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-1.5"
      >
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={false}
          title="Step or play through the runs"
          className="inline-flex h-9 min-w-0 items-center gap-2 rounded-full border border-line px-3 text-xs text-fg hover:bg-surface-2"
        >
          <History className="size-4 shrink-0 text-muted" />
          <span className="truncate tabular-nums">
            History · Run {index + 1} of {runs.length} · {date}
          </span>
        </button>
        <span className="flex-1" />
        {close}
      </div>
    );
  }
  return (
    <div
      role="group"
      aria-label={`History of ${name}`}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line bg-surface px-3 py-2"
    >
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? "Pause" : "Play the history"}
        title={playing ? "Pause" : "Play the history"}
        className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-accent-ink"
      >
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
      </button>
      <input
        type="range"
        min={0}
        max={last}
        step={1}
        value={index}
        onChange={(e) => {
          setPlaying(false);
          onIndex(Number(e.target.value));
        }}
        onKeyDown={(e) => {
          if (e.key === " ") {
            e.preventDefault();
            toggle();
          }
        }}
        aria-label={`Run in the history of ${name}`}
        aria-valuetext={`Run ${index + 1} of ${runs.length}, ${date}. ${line}`}
        aria-keyshortcuts="Space"
        className="h-9 min-w-40 flex-1 accent-(--color-accent)"
      />
      <div className="grid min-w-44 gap-0.5 text-xs leading-tight">
        <span className="text-fg tabular-nums">
          Run {index + 1} of {runs.length} · {date}
        </span>
        <span className="text-muted tabular-nums">{line}</span>
      </div>
      <button
        type="button"
        onClick={() => {
          setPlaying(false);
          setOpen(false);
        }}
        aria-expanded
        aria-label="Fold the history to a button"
        title="Fold the history to a button"
        className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
      >
        <ChevronDown className="size-4" />
      </button>
      {close}
    </div>
  );
}

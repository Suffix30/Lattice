/**
 * A watch's ship rhythm (rhythm.ts), in its open view: when the target usually changes, and
 * when a scan just after would be. Read from the watch's runs; nothing is sent anywhere.
 */
import { CalendarClock } from "lucide-react";
import { useEffect, useState } from "react";
import { getWatchRhythm } from "@/lib/monitor/api";
import { DAY_NAMES, rhythmText } from "@/lib/monitor/rhythm";
import type { RhythmView } from "@/lib/monitor/watches.server";

const when = (ms: number) => {
  const d = new Date(ms);
  return `${DAY_NAMES[d.getDay()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export function Rhythm({ watch, scan }: { watch: string; scan: boolean }) {
  const [view, setView] = useState<RhythmView | null>(null);
  useEffect(() => {
    let live = true;
    getWatchRhythm({ data: { watch } })
      .then((v) => live && setView(v))
      .catch(() => live && setView(null));
    return () => {
      live = false;
    };
  }, [watch]);
  if (!view) return null;
  const { rhythm, follows, nextShip } = view;
  return (
    <div className="grid gap-1 text-xs" aria-label="Rhythm">
      <span className="flex items-center gap-1.5 text-muted">
        <CalendarClock className="size-3.5" /> Rhythm
      </span>
      <p className="text-pretty text-fg">{rhythmText(rhythm)}</p>
      {rhythm.state === "found" && nextShip != null && (
        <p className="text-pretty text-muted">
          {follows
            ? `This watch also runs just after: next ${when(nextShip)}.`
            : scan
              ? `A scan just after (next ${when(nextShip)}) finds new hosts while they are new: add "rhythm": true to this watch in config.json.`
              : `A scan just after, next ${when(nextShip)}, finds new hosts while they are new.`}{" "}
          Times are this computer&apos;s.
        </p>
      )}
    </div>
  );
}

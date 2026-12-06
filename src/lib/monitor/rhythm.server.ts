/** A watch's ship rhythm (rhythm.ts), learned from its runs on disk. */
import { pathFor, readLines } from "@/lib/monitor/disk.server";
import type { Tally } from "@/lib/monitor/inventory";
import { changesOf, learnRhythm, localZone, type Rhythm, type Zone } from "@/lib/monitor/rhythm";

/** Runs read at most: about a year of runs every 6 hours. */
const MAX_RUNS = 1500;

export async function watchRhythm(id: string, zone: Zone = localZone): Promise<Rhythm> {
  const lines = await readLines<{ at?: unknown; baseline?: unknown; tally?: Partial<Tally> }>(
    pathFor("runs", id),
  );
  const runs = lines
    .slice(-MAX_RUNS)
    .filter((r) => r && typeof r.at === "number")
    .map((r) => ({
      at: r.at as number,
      baseline: r.baseline === true,
      changes: changesOf(r.tally),
    }));
  return learnRhythm(runs, zone);
}

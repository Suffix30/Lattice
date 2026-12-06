/**
 * A target's ship rhythm: when in the week it changes. Each run of a watch that found something
 * new, gone or back means the target shipped some time between the run before and that one.
 * Spread over the hours of the week that window covered, and set against how long the watch's
 * runs watched each hour, those windows show when changes land: "mostly Tuesday to Thursday,
 * 14:00 to 18:00". A scan just after that finds a new host while it is still new.
 *
 * Pure: the scheduler (rhythm.server.ts reads the runs) and the page use the same code.
 */
import type { Tally } from "@/lib/monitor/inventory";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** A window longer than this says nothing about the hour a change came: it is left out. */
export const MAX_WINDOW = 36 * HOUR;
/** Windows with a change needed before a rhythm is named. */
export const MIN_SHIPS = 4;
/** Watched time needed before a rhythm is named. */
const MIN_COVER = 7 * DAY;
/** The block of hours a rhythm names. */
const BLOCK = 4;
/** How much likelier a change must be inside the block than on average, and its share of all. */
const MIN_LIFT = 1.5;
const MIN_SHARE = 0.4;

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The day of the week (0 Sunday) and hour of a moment, in the time a rhythm is told in. */
export type Zone = (ms: number) => { day: number; hour: number };

export const localZone: Zone = (ms) => {
  const d = new Date(ms);
  return { day: d.getDay(), hour: d.getHours() };
};
export const utcZone: Zone = (ms) => {
  const d = new Date(ms);
  return { day: d.getUTCDay(), hour: d.getUTCHours() };
};

/** One run of a watch: when, whether it was the first (what already existed), what changed. */
export type RhythmRun = { at: number; baseline: boolean; changes: number };

/** Changes that mean the target itself changed. Findings are the scanner's, not a deploy. */
export function changesOf(t: Partial<Tally> | undefined): number {
  if (!t) return 0;
  const n = (v: number | undefined) => (typeof v === "number" && v > 0 ? v : 0);
  return (
    n(t.newHosts) +
    n(t.newPorts) +
    n(t.backHosts) +
    n(t.backPorts) +
    n(t.goneHosts) +
    n(t.gonePorts) +
    n(t.newWeb) +
    n(t.newTech) +
    n(t.backWeb) +
    n(t.backTech) +
    n(t.goneWeb) +
    n(t.goneTech)
  );
}

export type Rhythm =
  | {
      state: "learning";
      /** Windows short enough to place a change, those with one, and the time they watched. */
      windows: number;
      ships: number;
      watchedMs: number;
      /** What is still missing, in words. */
      need: string;
    }
  | {
      state: "none";
      windows: number;
      ships: number;
      watchedMs: number;
      perWeek: number;
      lastShip?: number;
    }
  | {
      state: "found";
      windows: number;
      ships: number;
      watchedMs: number;
      perWeek: number;
      lastShip?: number;
      /** The days changes come on (0 Sunday), or null for any day. */
      days: number[] | null;
      /** The block of hours, start and end (end is the hour after; it may pass midnight). */
      from: number;
      to: number;
      /** The part of all changes that came in that block, and how much likelier one is there. */
      share: number;
      lift: number;
    };

/** Add `len` of a window starting at `from` to each hour of the week it covers. */
function spread(from: number, to: number, zone: Zone, add: (bin: number, ms: number) => void) {
  let t = from;
  while (t < to) {
    const next = Math.min(to, Math.floor(t / HOUR) * HOUR + HOUR);
    const z = zone(t);
    add(z.day * 24 + z.hour, next - t);
    t = next;
  }
}

/** Learn the rhythm from a watch's runs (any order). */
export function learnRhythm(input: RhythmRun[], zone: Zone = localZone): Rhythm {
  const runs = [...input].filter((r) => Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
  const cover = new Float64Array(168);
  const ship = new Float64Array(168);
  let windows = 0;
  let ships = 0;
  let watchedMs = 0;
  let lastShip: number | undefined;
  for (let i = 1; i < runs.length; i++) {
    const cur = runs[i];
    if (cur.baseline) continue;
    const len = cur.at - runs[i - 1].at;
    if (len <= 0 || len > MAX_WINDOW) continue;
    windows++;
    watchedMs += len;
    spread(runs[i - 1].at, cur.at, zone, (bin, ms) => (cover[bin] += ms));
    if (cur.changes > 0) {
      ships++;
      lastShip = cur.at;
      // One deploy is one change, however much it added: each window weighs 1 in all.
      spread(runs[i - 1].at, cur.at, zone, (bin, ms) => (ship[bin] += ms / len));
    }
  }

  if (ships < MIN_SHIPS || watchedMs < MIN_COVER) {
    const wants: string[] = [];
    if (watchedMs < MIN_COVER) {
      const days = Math.ceil((MIN_COVER - watchedMs) / DAY);
      wants.push(`${days} more ${days === 1 ? "day" : "days"} of runs at most 36 hours apart`);
    }
    if (ships < MIN_SHIPS) {
      const more = MIN_SHIPS - ships;
      wants.push(`${more} more ${more === 1 ? "run" : "runs"} that see a change`);
    }
    return { state: "learning", windows, ships, watchedMs, need: wants.join(" and ") };
  }

  const perWeek = ships / (watchedMs / WEEK);
  const rate = (bins: number[]) => {
    let s = 0;
    let c = 0;
    for (const b of bins) {
      s += ship[b];
      c += cover[b];
    }
    return { s, c, r: c > 0 ? s / (c / HOUR) : 0 };
  };
  const all = rate([...Array(168).keys()]);
  const mean = all.r;

  // Days that see more than their share of changes.
  const dayBins = (d: number) => Array.from({ length: 24 }, (_, h) => d * 24 + h);
  let days: number[] | null = [0, 1, 2, 3, 4, 5, 6].filter((d) => {
    const x = rate(dayBins(d));
    return x.c >= 6 * HOUR && x.r >= mean * 1.25;
  });
  if (!days.length || days.length === 7) days = null;
  const onDays = days ?? [0, 1, 2, 3, 4, 5, 6];

  // The block of hours, on those days, where changes are likeliest.
  let best = { from: 0, s: 0, c: 0, r: -1 };
  for (let from = 0; from < 24; from++) {
    const bins = onDays.flatMap((d) =>
      Array.from({ length: BLOCK }, (_, k) => {
        const h = from + k;
        // A block past midnight runs into the next day.
        return (((d + Math.floor(h / 24)) % 7) * 24 + (h % 24)) % 168;
      }),
    );
    const x = rate(bins);
    // On a tie the later block wins: a scan after it comes after every change it holds.
    if (x.c >= HOUR && x.r >= best.r - 1e-9) best = { from, ...x };
  }
  const share = all.s > 0 ? best.s / all.s : 0;
  const lift = mean > 0 ? best.r / mean : 0;
  if (lift < MIN_LIFT || share < MIN_SHARE) {
    return { state: "none", windows, ships, watchedMs, perWeek, lastShip };
  }
  return {
    state: "found",
    windows,
    ships,
    watchedMs,
    perWeek,
    lastShip,
    days,
    from: best.from,
    to: (best.from + BLOCK) % 24,
    share,
    lift,
  };
}

/** How long after a rhythm's block a scan goes, so the change is in place. */
export const AFTER_BLOCK = 30 * 60_000;

/**
 * The first time at or after `after` that is just past the end of the rhythm's block on one of
 * its days: when to scan to catch a change while it is new. Null without a rhythm.
 */
export function nextShipScan(r: Rhythm, after: number, zone: Zone = localZone): number | null {
  if (r.state !== "found") return null;
  // From the hour `after` is in: 18:10 may still be just after an 18:00 block end.
  let t = Math.floor(after / HOUR) * HOUR;
  for (let i = 0; i < 8 * 24 + 1; i++, t += HOUR) {
    const z = zone(t);
    if (z.hour !== r.to) continue;
    // The day the block started on.
    const startDay = zone(t - BLOCK * HOUR).day;
    if (r.days && !r.days.includes(startDay)) continue;
    const at = t + AFTER_BLOCK;
    if (at >= after) return at;
  }
  return null;
}

const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** "Tue–Thu" for a run of days, "Mon, Wed" otherwise. */
export function dayText(days: number[] | null): string {
  if (!days) return "any day";
  const s = [...days].sort((a, b) => a - b);
  const run = s.every((d, i) => i === 0 || d === s[i - 1] + 1);
  return run && s.length > 2
    ? `${DAY_NAMES[s[0]]}–${DAY_NAMES[s[s.length - 1]]}`
    : s.map((d) => DAY_NAMES[d]).join(", ");
}

/** The rhythm in a sentence. */
export function rhythmText(r: Rhythm): string {
  if (r.state === "learning") return `Still learning: needs ${r.need}.`;
  const often =
    r.perWeek >= 1
      ? `about ${Math.round(r.perWeek)} ${Math.round(r.perWeek) === 1 ? "change" : "changes"} a week`
      : `about one change every ${Math.round(1 / r.perWeek)} weeks`;
  if (r.state === "none") return `No clear rhythm: changes come at any time (${often}).`;
  return `Changes land mostly ${r.days ? `on ${dayText(r.days)}` : "on any day"}, ${hh(r.from)}–${hh(r.to)} (${Math.round(r.share * 100)}% of them, ${often}).`;
}

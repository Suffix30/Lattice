import { describe, expect, it } from "vitest";
import {
  changesOf,
  dayText,
  learnRhythm,
  nextShipScan,
  rhythmText,
  utcZone,
  type RhythmRun,
} from "@/lib/monitor/rhythm";

const H = 3_600_000;
const D = 24 * H;
// A Monday, 00:00 UTC.
const MON = Date.UTC(2026, 5, 1);

/** Runs every `every` hours for `days` days; `changed` says which run windows saw a change. */
function runs(days: number, every: number, changed: (from: number, to: number) => boolean) {
  const out: RhythmRun[] = [{ at: MON, baseline: true, changes: 0 }];
  for (let at = MON + every * H; at <= MON + days * D; at += every * H) {
    out.push({ at, baseline: false, changes: changed(at - every * H, at) ? 2 : 0 });
  }
  return out;
}

/** Whether a window holds an hour of the week (UTC). */
const holds = (from: number, to: number, days: number[], hour: number) => {
  for (let t = from + 1; t <= to; t += H / 4) {
    const z = utcZone(t);
    if (days.includes(z.day) && z.hour === hour) return true;
  }
  return false;
};

describe("learnRhythm", () => {
  it("finds the days and hours a target changes on", () => {
    // Every 6 hours for 4 weeks; changes land on Tue–Thu between 12:00 and 18:00.
    const r = learnRhythm(
      runs(28, 6, (a, b) => holds(a, b, [2, 3, 4], 15)),
      utcZone,
    );
    expect(r).toMatchObject({ state: "found", days: [2, 3, 4], from: 14, to: 18, ships: 12 });
    if (r.state !== "found") return;
    expect(r.share).toBeGreaterThan(0.6);
    expect(r.perWeek).toBeCloseTo(3, 0);
    expect(rhythmText(r)).toBe(
      "Changes land mostly on Tue–Thu, 14:00–18:00 (67% of them, about 3 changes a week).",
    );
  });

  it("says when to scan: just after the block, on one of its days", () => {
    const r = learnRhythm(
      runs(28, 6, (a, b) => holds(a, b, [2, 3, 4], 15)),
      utcZone,
    );
    // From a Saturday: next Tuesday 18:30.
    const sat = MON + 5 * D + 9 * H;
    expect(nextShipScan(r, sat, utcZone)).toBe(MON + 7 * D + D + 18 * H + 30 * 60_000);
    // On Wednesday at 18:10: that same evening.
    const wed = MON + 2 * D + 18 * H + 10 * 60_000;
    expect(nextShipScan(r, wed, utcZone)).toBe(MON + 2 * D + 18 * H + 30 * 60_000);
  });

  it("finds no rhythm when changes come at any time", () => {
    let n = 0;
    const r = learnRhythm(
      runs(28, 6, () => n++ % 3 === 0),
      utcZone,
    );
    expect(r.state).toBe("none");
    expect(nextShipScan(r, MON, utcZone)).toBeNull();
    expect(rhythmText(r)).toMatch(
      /^No clear rhythm: changes come at any time \(about \d+ changes a week\)\.$/,
    );
  });

  it("keeps learning until it has enough, and says what it needs", () => {
    const r = learnRhythm(
      runs(3, 6, (a, b) => holds(a, b, [2], 15)),
      utcZone,
    );
    expect(r).toMatchObject({ state: "learning", ships: 1 });
    expect(rhythmText(r)).toBe(
      "Still learning: needs 4 more days of runs at most 36 hours apart and 3 more runs that see a change.",
    );
  });

  it("leaves out windows too long to place a change, and the first run", () => {
    // Weekly runs say nothing about the hour.
    const weekly = learnRhythm(
      runs(84, 24 * 7, () => true),
      utcZone,
    );
    expect(weekly).toMatchObject({ state: "learning", windows: 0 });
    // A baseline in the middle (a watch started over) isn't a change.
    const r = learnRhythm(
      [
        { at: MON, baseline: true, changes: 0 },
        { at: MON + H, baseline: true, changes: 50 },
      ],
      utcZone,
    );
    expect(r).toMatchObject({ windows: 0, ships: 0 });
  });
});

describe("changesOf", () => {
  it("counts what the target changed, not what the scanner found", () => {
    expect(
      changesOf({
        newHosts: 1,
        newPorts: 2,
        goneHosts: 1,
        gonePorts: 0,
        backHosts: 0,
        backPorts: 0,
        newWeb: 1,
        newTech: 1,
        newFindings: 9,
      }),
    ).toBe(6);
    expect(changesOf(undefined)).toBe(0);
  });
});

describe("dayText", () => {
  it("names a run of days as a range, and others one by one", () => {
    expect(dayText([4, 2, 3])).toBe("Tue–Thu");
    expect(dayText([1, 3])).toBe("Mon, Wed");
    expect(dayText([1, 2])).toBe("Mon, Tue");
    expect(dayText(null)).toBe("any day");
  });
});

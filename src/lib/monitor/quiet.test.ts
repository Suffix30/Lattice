import { describe, expect, it } from "vitest";
import { parseQuiet, quietEnd } from "./quiet";

const at = (h: number, m = 0, day = 10) => new Date(2026, 0, day, h, m, 0, 0).getTime();

describe("quiet hours", () => {
  it("reads a window, also one that runs past midnight", () => {
    expect(parseQuiet("22:00-07:00")).toEqual({ from: 1320, to: 420 });
    expect(parseQuiet(" 9:30 - 17:00 ")).toEqual({ from: 570, to: 1020 });
  });

  it("refuses anything that isn't a window", () => {
    for (const bad of ["", "22:00", "22:00-22:00", "25:00-07:00", "22:60-07:00", "a-b", "1-2-3"])
      expect(parseQuiet(bad), bad).toBeNull();
  });

  it("is outside the window in the day, inside it at night", () => {
    const q = parseQuiet("22:00-07:00")!;
    expect(quietEnd(q, at(12))).toBeNull();
    expect(quietEnd(q, at(7, 0))).toBeNull();
    expect(quietEnd(q, at(21, 59))).toBeNull();
    expect(quietEnd(q, at(22, 0))).not.toBeNull();
    expect(quietEnd(q, at(3))).not.toBeNull();
  });

  it("ends the window at the next time the clock reads its end", () => {
    const q = parseQuiet("22:00-07:00")!;
    // Before midnight the end is tomorrow morning; after midnight it is the same morning.
    expect(quietEnd(q, at(23))! - at(7, 0, 11)).toBeLessThan(60_000);
    expect(quietEnd(q, at(23))!).toBeGreaterThanOrEqual(at(7, 0, 11));
    expect(quietEnd(q, at(3))!).toBeGreaterThanOrEqual(at(7, 0, 10));
    expect(quietEnd(q, at(3))! - at(7, 0, 10)).toBeLessThan(60_000);
  });

  it("handles a window inside one day", () => {
    const q = parseQuiet("09:00-17:00")!;
    expect(quietEnd(q, at(8, 59))).toBeNull();
    expect(quietEnd(q, at(12))!).toBeGreaterThanOrEqual(at(17));
    expect(quietEnd(q, at(17))).toBeNull();
  });
});

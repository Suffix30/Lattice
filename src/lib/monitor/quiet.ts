/**
 * Quiet hours: a window of the day, in the computer's own time, in which a watch does not
 * start a scan. Written "22:00-07:00" (it may run past midnight). A run that falls due inside
 * the window waits until the window ends; a scan already running is left to finish.
 */

export type Quiet = {
  /** Minutes after midnight the quiet window starts and ends. */
  from: number;
  to: number;
};

const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const MINUTE = 60_000;

function minutes(text: string): number | null {
  const m = text.trim().match(CLOCK);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** "22:00-07:00" as a window; null when it isn't one, or is empty or the whole day. */
export function parseQuiet(text: string): Quiet | null {
  const parts = text.split("-");
  if (parts.length !== 2) return null;
  const from = minutes(parts[0]);
  const to = minutes(parts[1]);
  if (from == null || to == null || from === to) return null;
  return { from, to };
}

/**
 * When the quiet window that `at` falls in ends, or null when `at` is outside it. Uses the
 * computer's local time, so a clock change moves the window with it.
 */
export function quietEnd(quiet: Quiet, at: number): number | null {
  const now = new Date(at);
  const minute = now.getHours() * 60 + now.getMinutes();
  const inside =
    quiet.from < quiet.to
      ? minute >= quiet.from && minute < quiet.to
      : minute >= quiet.from || minute < quiet.to;
  if (!inside) return null;
  // The next time the clock reads `to`, counting from now.
  const end = new Date(at);
  end.setHours(Math.floor(quiet.to / 60), quiet.to % 60, 0, 0);
  if (end.getTime() <= at) end.setDate(end.getDate() + 1);
  // A little slack so the tick that follows the end is never still inside the window.
  return end.getTime() + MINUTE / 6;
}

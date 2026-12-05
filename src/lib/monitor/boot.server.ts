/**
 * Starts the background monitor: one tick every 30 seconds, for as long as the server runs.
 * Safe to call any number of times. In a built server a Nitro start-up plugin calls it at
 * boot; in `vite dev` the first page request does.
 */
export const TICK_MS = 30_000;

type Held = { timer: ReturnType<typeof setInterval>; tick: () => Promise<void> };

// On globalThis so a reloaded module (dev server) replaces the old timer instead of
// leaving a second one running beside it.
const g = globalThis as { __latticeMonitor?: Held; __latticeTicking?: boolean };

async function tick(): Promise<void> {
  // A slow tick (a big run, a sleeping WSL distro) never overlaps the next one.
  if (g.__latticeTicking) return;
  g.__latticeTicking = true;
  try {
    if (process.env.LATTICE_MONITOR === "off") return;
    const { runWatches, currentConfig } = await import("@/lib/monitor/watches.server");
    await runWatches();
    const { runScanWatches } = await import("@/lib/monitor/scheduler.server");
    await runScanWatches(currentConfig().scans);
  } catch (e) {
    console.error("[lattice] monitor tick failed:", e instanceof Error ? e.message : e);
  } finally {
    g.__latticeTicking = false;
  }
}

export function startMonitor(): void {
  const held = g.__latticeMonitor;
  if (held && held.tick === tick) return;
  if (held) clearInterval(held.timer);
  const timer = setInterval(() => void g.__latticeMonitor?.tick(), TICK_MS);
  timer.unref();
  g.__latticeMonitor = { timer, tick };
  void tick();
}

/** Whether the 30-second tick is running in this process. */
export function isTicking(): boolean {
  return Boolean(g.__latticeMonitor);
}

export function stopMonitor(): void {
  const held = g.__latticeMonitor;
  if (held) clearInterval(held.timer);
  g.__latticeMonitor = undefined;
}

/**
 * Starts the background monitor: one tick every 30 seconds, for as long as the server runs.
 * Safe to call any number of times. In a built server a Nitro start-up plugin calls it at
 * boot; in `vite dev` the first page request does.
 */
export const TICK_MS = 30_000;

type Held = { timer: ReturnType<typeof setInterval>; tick: () => Promise<void> };

// On globalThis so a reloaded module (dev server) replaces the old timer instead of
// leaving a second one running beside it.
const g = globalThis as {
  __latticeMonitor?: Held;
  __latticeTicking?: boolean;
  __latticeReconciled?: boolean;
  __latticeSignals?: boolean;
  __latticeStopping?: Promise<void>;
};

async function tick(): Promise<void> {
  // A slow tick (a big run, a sleeping WSL distro) never overlaps the next one.
  if (g.__latticeTicking) return;
  g.__latticeTicking = true;
  try {
    const { runWatches, currentConfig, loadConfig } = await import("@/lib/monitor/watches.server");
    if (!g.__latticeReconciled) {
      // Before anything starts: stop scanners an earlier Lattice left running, and record
      // their runs as interrupted. Done even with the monitor off; it only ever stops things.
      g.__latticeReconciled = true;
      const { reconcileOnStart } = await import("@/lib/monitor/scheduler.server");
      await reconcileOnStart((await loadConfig()).scans);
    }
    // WSL's link to Windows programs, which another distro shutting down removes: done even
    // with the monitor off, since an AI tool in WSL needs it to reach Lattice at all.
    const { keepWslLink } = await import("@/lib/scan/wsllink.server");
    await keepWslLink().catch(() => undefined);
    // A VPN in WSL whose packets are too big for WSL's network: lowered so big replies arrive.
    const { keepVpnMtu } = await import("@/lib/scan/wslmtu.server");
    await keepVpnMtu().catch(() => undefined);
    if (process.env.LATTICE_MONITOR === "off") return;
    await runWatches();
    const { runScanWatches } = await import("@/lib/monitor/scheduler.server");
    await runScanWatches(currentConfig().scans);
  } catch (e) {
    console.error("[lattice] monitor tick failed:", e instanceof Error ? e.message : e);
  } finally {
    g.__latticeTicking = false;
  }
}

/**
 * Lattice is stopping: stop running scans and record watch runs as interrupted. Safe to call
 * more than once; every call waits for the same stop.
 */
export function shutdownScans(): Promise<void> {
  g.__latticeStopping ??= (async () => {
    stopMonitor();
    try {
      const { shutdownScans: stop } = await import("@/lib/monitor/scheduler.server");
      await stop();
    } catch (e) {
      console.error("[lattice] stopping scans failed:", e instanceof Error ? e.message : e);
    }
  })();
  return g.__latticeStopping;
}

/**
 * On Ctrl+C or a stop request, stop the scans first. Where nothing else handles the signal,
 * exit once they have stopped; where something does (the built server's own graceful close),
 * leave the exit to it, with a fallback so the process never lingers.
 */
function handleSignals(): void {
  if (g.__latticeSignals) return;
  g.__latticeSignals = true;
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    const onSignal = () => {
      if (g.__latticeStopping) {
        // Asked twice: stop now.
        process.exit(code);
      }
      void shutdownScans().then(() => {
        if (process.listenerCount(signal) <= 1) process.exit(code);
        setTimeout(() => process.exit(code), 3000).unref();
      });
    };
    process.on(signal, onSignal);
  }
}

export function startMonitor(): void {
  handleSignals();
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

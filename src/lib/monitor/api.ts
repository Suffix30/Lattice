import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { MonitorView, RunRecord, RunText, WatchTimeline } from "@/lib/monitor/watches.server";

// These only read what the monitor has kept, or start a watch's history from a file. No
// function here can add or change a watch or the webhook address: those come from the
// environment or a file edited by hand. Each handler imports lazily so node:fs never
// reaches the browser bundle, and each checks the request comes from this computer.

const watchSchema = z.object({ watch: z.string().regex(/^[a-f0-9]{16}$/) });

async function guard(): Promise<void> {
  const { requestBlockedReason } = await import("@/lib/scan/runner.server");
  const reason = requestBlockedReason();
  if (reason) throw new Error(reason);
}

export const getMonitor = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<MonitorView> => {
    await guard();
    const { startMonitor, isTicking } = await import("@/lib/monitor/boot.server");
    // In `vite dev` nothing else has started the monitor yet.
    startMonitor();
    const { monitorView } = await import("@/lib/monitor/watches.server");
    return monitorView(isTicking());
  });

export const getWatchRuns = createServerFn({ method: "POST" })
  .validator(watchSchema)
  .handler(async ({ data }): Promise<RunRecord[]> => {
    await guard();
    const { watchRuns } = await import("@/lib/monitor/watches.server");
    return watchRuns(data.watch);
  });

export const getRunText = createServerFn({ method: "POST" })
  .validator(watchSchema.extend({ key: z.string().min(1).max(400) }))
  .handler(async ({ data }): Promise<RunText> => {
    await guard();
    const { runText } = await import("@/lib/monitor/watches.server");
    return runText(data.watch, data.key);
  });

export const getWatchTimeline = createServerFn({ method: "POST" })
  .validator(watchSchema)
  .handler(async ({ data }): Promise<WatchTimeline | null> => {
    await guard();
    const { watchTimeline } = await import("@/lib/monitor/watches.server");
    return watchTimeline(data.watch);
  });

export const seedWatchFrom = createServerFn({ method: "POST" })
  .validator(watchSchema.extend({ path: z.string().trim().min(1).max(1024) }))
  .handler(async ({ data }): Promise<{ hosts: number; ports: number }> => {
    await guard();
    const { seedWatch } = await import("@/lib/monitor/watches.server");
    return seedWatch(data.watch, data.path);
  });

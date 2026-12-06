import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { InboxItem } from "@/lib/monitor/inbox";
import type {
  MonitorView,
  LogEntry,
  RunRecord,
  RhythmView,
  RunText,
  WatchTimeline,
  WebhookView,
} from "@/lib/monitor/watches.server";

// These read what the monitor has kept, start a watch's history from a file, mark changes
// reviewed, and set, test and clear the webhook address. No function here can add or change
// a watch: those come from the environment or a file edited by hand. The webhook address is
// never sent back to the page, only a masked form of it. Each handler imports lazily so
// node:fs never reaches the browser bundle. Who may call them is checked once, in
// src/start.ts, and every one of them goes through it (the launch key and the cross-site check).

const watchSchema = z.object({ watch: z.string().regex(/^[a-f0-9]{16}$/) });

export const getMonitor = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<MonitorView> => {
    const { startMonitor, isTicking } = await import("@/lib/monitor/boot.server");
    // In `vite dev` nothing else has started the monitor yet.
    startMonitor();
    const { monitorView } = await import("@/lib/monitor/watches.server");
    return monitorView(isTicking());
  });

export const getWatchRuns = createServerFn({ method: "POST" })
  .validator(watchSchema)
  .handler(async ({ data }): Promise<RunRecord[]> => {
    const { watchRuns } = await import("@/lib/monitor/watches.server");
    return watchRuns(data.watch);
  });

export const getWatchRhythm = createServerFn({ method: "POST" })
  .validator(watchSchema)
  .handler(async ({ data }): Promise<RhythmView> => {
    const { watchRhythmView } = await import("@/lib/monitor/watches.server");
    return watchRhythmView(data.watch);
  });

export const getRunLog = createServerFn({ method: "POST" })
  .validator(watchSchema)
  .handler(async ({ data }): Promise<LogEntry[]> => {
    const { watchRunLog } = await import("@/lib/monitor/watches.server");
    return watchRunLog(data.watch);
  });

export const getRunText = createServerFn({ method: "POST" })
  .validator(watchSchema.extend({ key: z.string().min(1).max(400) }))
  .handler(async ({ data }): Promise<RunText> => {
    const { runText } = await import("@/lib/monitor/watches.server");
    return runText(data.watch, data.key);
  });

export const getWatchTimeline = createServerFn({ method: "POST" })
  .validator(watchSchema)
  .handler(async ({ data }): Promise<WatchTimeline | null> => {
    const { watchTimeline } = await import("@/lib/monitor/watches.server");
    return watchTimeline(data.watch);
  });

export const seedWatchFrom = createServerFn({ method: "POST" })
  .validator(watchSchema.extend({ path: z.string().trim().min(1).max(1024) }))
  .handler(async ({ data }): Promise<{ hosts: number; ports: number }> => {
    const { seedWatch } = await import("@/lib/monitor/watches.server");
    return seedWatch(data.watch, data.path);
  });

export const getChanges = createServerFn({ method: "POST" })
  .validator(watchSchema)
  .handler(async ({ data }): Promise<InboxItem[]> => {
    const { watchChanges } = await import("@/lib/monitor/watches.server");
    return watchChanges(data.watch);
  });

export const markChanges = createServerFn({ method: "POST" })
  .validator(
    watchSchema.extend({
      ids: z.union([z.literal("all"), z.array(z.string().min(1).max(40)).min(1).max(500)]),
      reviewed: z.boolean(),
    }),
  )
  .handler(async ({ data }): Promise<{ changed: number; unread: number }> => {
    const { reviewChanges } = await import("@/lib/monitor/watches.server");
    return reviewChanges(data.watch, data.ids, data.reviewed);
  });

export const getUnread = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<number> => {
    const { totalUnread } = await import("@/lib/monitor/watches.server");
    return totalUnread();
  });

export const saveWebhook = createServerFn({ method: "POST" })
  .validator(
    z.object({
      // Left out, the address already stored is kept (to change only the other settings).
      url: z.string().max(2048).optional(),
      kind: z.enum(["auto", "discord", "ntfy", "json"]),
      names: z.boolean(),
      digest: z.boolean(),
    }),
  )
  .handler(async ({ data }): Promise<WebhookView> => {
    const { setWebhook } = await import("@/lib/monitor/watches.server");
    return setWebhook(data);
  });

export const removeWebhook = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<WebhookView> => {
    const { clearWebhook } = await import("@/lib/monitor/watches.server");
    return clearWebhook();
  });

export const sendTestWebhook = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<string> => {
    const { testWebhook } = await import("@/lib/monitor/watches.server");
    return testWebhook();
  });

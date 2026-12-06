import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAX_TAKEOVER_NAMES, type TakeoverReport } from "@/lib/graph/takeover";
import { tidyProgram } from "@/lib/scan/program";
import {
  locationId,
  programSchema,
  sshUser as sshUserPattern,
  startSchema,
} from "@/lib/scan/schema";
import { SCAN_OFF, scanOff } from "@/lib/scan/switches";
import {
  type FileTail,
  type JobView,
  type LocationDetail,
  type RecentScan,
  type RunLogEntry,
  type RunnerInfo,
  type SshKeyInfo,
  type StartPreview,
} from "@/lib/scan/types";

// Each handler imports the runner lazily so node:child_process never reaches the browser bundle.

const sshUser = sshUserPattern.optional();

export const getRunnerInfo = createServerFn({ method: "POST" })
  .validator(z.object({ recheck: z.boolean().optional() }))
  .handler(async ({ data }): Promise<RunnerInfo> => {
    const { runnerInfo } = await import("@/lib/scan/runner.server");
    return runnerInfo(Boolean(data.recheck));
  });

export const getLocationDetail = createServerFn({ method: "POST" })
  .validator(z.object({ location: locationId, sshUser, recheck: z.boolean().optional() }))
  .handler(async ({ data }): Promise<LocationDetail> => {
    const { detailFor } = await import("@/lib/scan/runner.server");
    return detailFor(data.location, data.sshUser, Boolean(data.recheck));
  });

export const startLocation = createServerFn({ method: "POST" })
  .validator(z.object({ location: locationId }))
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const { startLocationNow } = await import("@/lib/scan/runner.server");
    await startLocationNow(data.location);
    return { ok: true };
  });

export const getSshKey = createServerFn({ method: "POST" })
  .validator(z.object({ create: z.boolean().optional() }))
  .handler(async ({ data }): Promise<SshKeyInfo> => {
    const { sshKey } = await import("@/lib/scan/runner.server");
    return sshKey(Boolean(data.create));
  });

export const startScan = createServerFn({ method: "POST" })
  .validator(startSchema)
  .handler(async ({ data }): Promise<JobView> => {
    const { startJob } = await import("@/lib/scan/runner.server");
    return startJob(data);
  });

/** What Start would run, and what the scope file says, without starting anything. */
export const previewScan = createServerFn({ method: "POST" })
  .validator(startSchema.omit({ authorized: true, auto: true }))
  .handler(async ({ data }): Promise<StartPreview> => {
    const { previewJob } = await import("@/lib/scan/runner.server");
    return previewJob(data);
  });

/** Every scan Lattice has started, newest first. */
export const getRunHistory = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<RunLogEntry[]> => {
    const { runHistory } = await import("@/lib/scan/runner.server");
    return runHistory();
  });

const idSchema = z.object({
  id: z.string().regex(/^scan-[a-z0-9-]+$/),
  withOutput: z.boolean().optional(),
  /** Return only the output after this many characters (see JobView.outputSize). */
  since: z.number().int().min(0).optional(),
});

export const getScan = createServerFn({ method: "POST" })
  .validator(idSchema)
  .handler(async ({ data }): Promise<JobView | null> => {
    const { jobStatus } = await import("@/lib/scan/runner.server");
    return jobStatus(data.id, Boolean(data.withOutput), data.since);
  });

const tailSchema = z.object({
  /** This PC, or a WSL distro whose own paths (/home/…, ~/…) the file is under. */
  location: z.string().regex(/^(local|wsl:[\w.-]{1,64})$/i),
  path: z.string().trim().min(1).max(1024),
  offset: z.number().int().min(0),
  skip: z.boolean().optional(),
});

export const tailFile = createServerFn({ method: "POST" })
  .validator(tailSchema)
  .handler(async ({ data }): Promise<FileTail> => {
    const { tailAt } = await import("@/lib/scan/follow.server");
    return tailAt(data.location, data.path, data.offset, Boolean(data.skip));
  });

/**
 * BBOT's recent scans on this PC or in a WSL distro, for Follow's picker. Like every server
 * function it needs the launch key (src/start.ts). It reads files at a location, so
 * LATTICE_SCAN=off stops it, as it stops tailFile.
 */
export const listRecent = createServerFn({ method: "POST" })
  .validator(z.object({ location: tailSchema.shape.location }))
  .handler(async ({ data }): Promise<RecentScan[]> => {
    if (scanOff()) throw new Error(SCAN_OFF);
    const { listRecentScans } = await import("@/lib/scan/recent.server");
    return listRecentScans(data.location);
  });

export const stopScan = createServerFn({ method: "POST" })
  .validator(idSchema)
  .handler(async ({ data }): Promise<JobView | null> => {
    const { stopJob } = await import("@/lib/scan/runner.server");
    return stopJob(data.id);
  });

const hostName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);

/**
 * Check names that may be open to takeover (see takeover.server.ts). It asks DNS about them
 * and sends requests to them, so it needs the same yes as a scan, and LATTICE_SCAN=off stops it.
 */
export const checkTakeovers = createServerFn({ method: "POST" })
  .validator(
    z.object({
      names: z.array(hostName).min(1).max(MAX_TAKEOVER_NAMES),
      authorized: z.literal(true),
      program: programSchema.optional(),
    }),
  )
  .handler(async ({ data }): Promise<TakeoverReport> => {
    if (scanOff()) throw new Error(SCAN_OFF);
    const { checkTakeovers: run } = await import("@/lib/graph/takeover.server");
    return run(data.names, tidyProgram(data.program));
  });

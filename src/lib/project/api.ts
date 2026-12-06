import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type {
  OpenedProject,
  ProjectInfo,
  ProjectRun,
  ProjectRuns,
  ProjectSummary,
} from "@/lib/project/projects.server";

// Projects on disk: list, make and open them, save what the page holds for one, keep a scan's
// output in one and read it back. Nothing here deletes. Who may call them is checked once, in
// src/start.ts (the launch key and the cross-site check). Each handler imports lazily so
// node:fs never reaches the browser bundle.

const id = z.string().regex(/^[a-f0-9]{16}$/);

export const getProjects = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<ProjectSummary[]> => {
    const { listProjects } = await import("@/lib/project/projects.server");
    return listProjects();
  });

export const getProjectRuns = createServerFn({ method: "POST" })
  .validator(z.object({}))
  .handler(async (): Promise<ProjectRuns[]> => {
    const { newestProjectRuns } = await import("@/lib/project/projects.server");
    return newestProjectRuns();
  });

export const newProject = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().min(1).max(400) }))
  .handler(async ({ data }): Promise<ProjectInfo> => {
    const { createProject } = await import("@/lib/project/projects.server");
    return createProject(data.name);
  });

export const getProject = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }): Promise<OpenedProject> => {
    const { openProject } = await import("@/lib/project/projects.server");
    return openProject(data.id);
  });

export const putProjectState = createServerFn({ method: "POST" })
  .validator(z.object({ id, state: z.record(z.string(), z.unknown()) }))
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const { saveProjectState } = await import("@/lib/project/projects.server");
    await saveProjectState(data.id, data.state);
    return { ok: true };
  });

export const putProjectRun = createServerFn({ method: "POST" })
  .validator(z.object({ id, name: z.string().max(400), text: z.string().min(1).max(48_000_000) }))
  .handler(async ({ data }): Promise<{ run: ProjectRun; added: boolean }> => {
    const { addProjectRun } = await import("@/lib/project/projects.server");
    return addProjectRun(data.id, data.name, data.text);
  });

export const getProjectRun = createServerFn({ method: "POST" })
  .validator(z.object({ id, run: id }))
  .handler(async ({ data }): Promise<string> => {
    const { readProjectRun } = await import("@/lib/project/projects.server");
    return readProjectRun(data.id, data.run);
  });

/**
 * Keep a scan Lattice ran in a project, read on the server from the scan's own output. A scan
 * drawn live hands the page its events as they come, never one whole file, so the page has
 * nothing to send; this keeps it without carrying the output to the page and back.
 */
export const keepScanInProject = createServerFn({ method: "POST" })
  .validator(
    z.object({ id, scan: z.string().regex(/^scan-[a-z0-9-]+$/), name: z.string().max(400) }),
  )
  .handler(async ({ data }): Promise<{ run: ProjectRun; added: boolean }> => {
    const { jobStatus } = await import("@/lib/scan/runner.server");
    const job = jobStatus(data.scan, true);
    if (!job) throw new Error("Lattice no longer has that scan.");
    if (job.state === "running") throw new Error("That scan is still running.");
    if (!job.output?.trim()) throw new Error("That scan wrote nothing to keep.");
    const { addProjectRun } = await import("@/lib/project/projects.server");
    return addProjectRun(data.id, data.name, job.output);
  });

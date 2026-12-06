/**
 * Projects on disk: a folder per engagement in Lattice's data folder,
 * `<data>/projects/<id>/`, holding
 *
 * - `project.json`: its name and when it was made;
 * - `state.json`: the names, scope marks, rules, statuses, notes and scan history the page
 *   saved for it (checked again by the page when it is opened);
 * - `runs/<run>.txt`, listed in `runs.jsonl`: each scan loaded while it was open, exactly as
 *   the scanner wrote it.
 *
 * Folder and file names are ids this server made; a project's name is only ever data. Every
 * write goes through the data folder's one-at-a-time safe write. Nothing is deleted here: a
 * project is removed by deleting its folder.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  appendLine,
  dataDir,
  newId,
  readJson,
  readLines,
  safeId,
  writeJson,
  writeText,
} from "@/lib/monitor/disk.server";
import { cleanScanText } from "@/lib/text";

/** The most text one run may hold, and one project's saved state. */
export const RUN_MAX_CHARS = 48_000_000;
export const STATE_MAX_CHARS = 16_000_000;
const NAME_MAX = 80;

export type ProjectInfo = { id: string; name: string; created: number };
export type ProjectRun = { id: string; at: number; name: string; size: number; hash: string };
export type ProjectSummary = ProjectInfo & { runs: number; updated: number };
/** `state` is the saved state as text, for the page to check; null before anything is saved. */
export type OpenedProject = { project: ProjectInfo; state: string | null; runs: ProjectRun[] };

const SAFE = /^[a-f0-9]{16}$/;

export const projectsDir = () => join(dataDir(), "projects");
const dir = (id: string) => join(projectsDir(), safeId(id));
const infoPath = (id: string) => join(dir(id), "project.json");
const statePath = (id: string) => join(dir(id), "state.json");
const indexPath = (id: string) => join(dir(id), "runs.jsonl");
const runPath = (id: string, run: string) => join(dir(id), "runs", `${safeId(run)}.txt`);

/** A project's name as it is kept and shown: one line of plain text, or null when empty. */
export function cleanProjectName(name: string): string | null {
  const n = cleanScanText(name).replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  return n || null;
}

const isRun = (v: unknown): v is ProjectRun => {
  const r = v as ProjectRun;
  return (
    typeof r === "object" &&
    r !== null &&
    typeof r.id === "string" &&
    SAFE.test(r.id) &&
    typeof r.at === "number" &&
    typeof r.name === "string" &&
    typeof r.size === "number" &&
    typeof r.hash === "string"
  );
};

async function info(id: string): Promise<ProjectInfo | null> {
  const r = await readJson<{ name?: unknown; created?: unknown }>(infoPath(id));
  if (r.state !== "ok" || typeof r.value !== "object" || r.value === null) return null;
  const name = typeof r.value.name === "string" ? cleanProjectName(r.value.name) : null;
  const created = typeof r.value.created === "number" ? r.value.created : 0;
  return name ? { id, name, created } : null;
}

async function mustExist(id: string): Promise<ProjectInfo> {
  const p = await info(id);
  if (!p) throw new Error("That project is gone from Lattice's data folder.");
  return p;
}

export async function runsOf(id: string): Promise<ProjectRun[]> {
  return (await readLines(indexPath(id))).filter(isRun);
}

export async function listProjects(): Promise<ProjectSummary[]> {
  let names: string[];
  try {
    names = await readdir(projectsDir());
  } catch {
    return [];
  }
  const out: ProjectSummary[] = [];
  for (const id of names.filter((n) => SAFE.test(n))) {
    const p = await info(id);
    if (!p) continue;
    const runs = await runsOf(id);
    const changed = await stat(statePath(id))
      .then((s) => s.mtimeMs)
      .catch(() => 0);
    out.push({ ...p, runs: runs.length, updated: Math.max(changed, runs.at(-1)?.at ?? 0) });
  }
  return out.sort((a, b) => b.updated - a.updated || b.created - a.created);
}

export async function createProject(name: string, now = Date.now()): Promise<ProjectInfo> {
  const clean = cleanProjectName(name);
  if (!clean) throw new Error("Give the project a name.");
  const taken = (await listProjects()).some((p) => p.name.toLowerCase() === clean.toLowerCase());
  if (taken) throw new Error(`There is already a project called "${clean}".`);
  const id = newId();
  await writeJson(infoPath(id), { name: clean, created: now });
  return { id, name: clean, created: now };
}

export async function openProject(id: string): Promise<OpenedProject> {
  const project = await mustExist(id);
  let state: string | null = null;
  try {
    state = await readFile(statePath(id), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`The saved state of "${project.name}" can't be read.`);
    }
  }
  return { project, state, runs: await runsOf(id) };
}

/** Save what the page holds for the project. Only an object of a sane size is written. */
export async function saveProjectState(id: string, state: unknown): Promise<void> {
  await mustExist(id);
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    throw new Error("That is not a project's state.");
  }
  if (JSON.stringify(state).length > STATE_MAX_CHARS) {
    throw new Error("The project's names, notes and history are too big to save.");
  }
  await writeJson(statePath(id), state);
}

/**
 * Keep a scan's own output in the project. The same text twice is kept once: the run it
 * already is comes back.
 */
export async function addProjectRun(
  id: string,
  name: string,
  text: string,
  now = Date.now(),
): Promise<{ run: ProjectRun; added: boolean }> {
  await mustExist(id);
  if (!text.trim()) throw new Error("That scan is empty.");
  if (text.length > RUN_MAX_CHARS) throw new Error("That scan is too big to keep in a project.");
  const hash = createHash("sha256").update(text).digest("hex");
  const known = (await runsOf(id)).find((r) => r.hash === hash);
  if (known) return { run: known, added: false };
  const run: ProjectRun = {
    id: newId(),
    at: now,
    name: cleanProjectName(name) ?? "Scan",
    size: Buffer.byteLength(text, "utf8"),
    hash,
  };
  await writeText(runPath(id, run.id), text);
  await appendLine(indexPath(id), run);
  return { run, added: true };
}

/** A run's output as the scanner wrote it. */
export async function readProjectRun(id: string, run: string): Promise<string> {
  await mustExist(id);
  if (!(await runsOf(id)).some((r) => r.id === run)) {
    throw new Error("That run is not in this project.");
  }
  try {
    return await readFile(runPath(id, run), "utf8");
  } catch {
    throw new Error("That run's file is gone from the project folder.");
  }
}

/** A project's newest run of each scan history, for variant hunting across every project. */
export type ProjectRuns = {
  name: string;
  /** JSON: each history's key → [its newest run]. */ histories: string;
};

/**
 * The newest run of each history every project saved. Only runs are read, never the names,
 * marks or notes; a state that can't be read is passed over. The page checks each run again.
 */
export async function newestProjectRuns(): Promise<ProjectRuns[]> {
  const out: ProjectRuns[] = [];
  for (const p of await listProjects()) {
    let state: unknown;
    try {
      state = JSON.parse(await readFile(statePath(p.id), "utf8"));
    } catch {
      continue;
    }
    const all = (state as { histories?: unknown })?.histories;
    if (!all || typeof all !== "object" || Array.isArray(all)) continue;
    const histories: Record<string, unknown[]> = {};
    for (const [key, list] of Object.entries(all)) {
      if (!Array.isArray(list) || !list.length) continue;
      const at = (s: unknown) => Number((s as { at?: unknown })?.at) || 0;
      histories[key] = [list.reduce((a, b) => (at(b) > at(a) ? b : a))];
    }
    if (Object.keys(histories).length)
      out.push({ name: p.name, histories: JSON.stringify(histories) });
  }
  return out;
}

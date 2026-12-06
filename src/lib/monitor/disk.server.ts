/**
 * Lattice's data folder: `LATTICE_HOME`, or `.lattice` in the home folder. Everything here
 * is written one write at a time, to a temp file that is flushed and then renamed over the
 * real one, so a crash or a power cut leaves the old file or the new one, never half of
 * each. File names are built only from ids the server made (see `safeId`), never from
 * anything read out of a scan or typed into the page.
 */
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function dataDir(): string {
  const home = process.env.LATTICE_HOME?.trim();
  return home ? home : join(homedir(), ".lattice");
}

/** An id this server made: lowercase hex, so it can never climb out of the data folder. */
const SAFE_ID = /^[a-f0-9]{16}$/;

export function newId(): string {
  return randomBytes(8).toString("hex");
}

export function safeId(id: string): string {
  if (!SAFE_ID.test(id)) throw new Error("Not an id Lattice made.");
  return id;
}

export type FileKind = "inventory" | "runs" | "scanstate" | "attempts";

/** Where a file of a given kind lives. `id` must be one `safeId` accepts. */
export function pathFor(kind: FileKind, id: string): string {
  const ext = kind === "runs" || kind === "attempts" ? "jsonl" : "json";
  return join(dataDir(), kind, `${safeId(id)}.${ext}`);
}

/** The ids that have a file of this kind. */
export async function idsWith(kind: FileKind): Promise<string[]> {
  try {
    return (await readdir(join(dataDir(), kind)))
      .map((n) => n.replace(/\.jsonl?$/, ""))
      .filter((n) => SAFE_ID.test(n));
  } catch {
    return [];
  }
}

/** A watch run's output, kept on disk: `<data>/output/<watch>/<run>.<ext>`. */
export function outputPath(watch: string, run: string, ext: "ndjson" | "xml"): string {
  return join(dataDir(), "output", safeId(watch), `${safeId(run)}.${ext}`);
}

export const configPath = () => join(dataDir(), "config.json");
/** The webhook address the page set: its own file, readable by its owner only. */
export const webhookPath = () => join(dataDir(), "webhook.json");
/** When the last daily digest went out. */
export const digestPath = () => join(dataDir(), "digest.json");
export const logPath = () => join(dataDir(), "log.jsonl");

// ---------------------------------------------------------------- one write at a time

const held = globalThis as { __latticeWrites?: Promise<unknown> };

/** Run `job` after every earlier write has finished, whether or not they succeeded. */
export function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = (held.__latticeWrites ?? Promise.resolve()).then(job, job);
  held.__latticeWrites = run.catch(() => undefined);
  return run;
}

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_DELAYS = [10, 25, 50, 100, 150, 200, 300, 400, 500, 600];

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Rename, trying again when the target is held open by another program. Windows refuses
 * to rename over a file another process (a virus scanner, an editor) has open.
 */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (!RETRY_CODES.has(code) || i >= RETRY_DELAYS.length) throw e;
      await sleep(RETRY_DELAYS[i]);
    }
  }
}

export type Read<T> =
  { state: "missing" } | { state: "ok"; value: T } | { state: "unreadable"; error: string };

export async function readJson<T = unknown>(path: string): Promise<Read<T>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    return { state: "unreadable", error: e instanceof Error ? e.message : String(e) };
  }
  try {
    return { state: "ok", value: JSON.parse(text.replace(/^\uFEFF/, "")) as T };
  } catch (e) {
    return { state: "unreadable", error: e instanceof Error ? e.message : String(e) };
  }
}

async function writeAtomic(path: string, data: string, mode?: number): Promise<void> {
  await mkdir(dirname(path), mode ? { recursive: true, mode: 0o700 } : { recursive: true });
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    // `mode` applies where the OS has file modes (not Windows); the new file is made with it,
    // so there is no moment when it can be read by anyone else.
    const file = await open(temp, "w", mode);
    try {
      await file.writeFile(data, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await renameWithRetry(temp, path);
  } catch (e) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw e;
  }
}

/**
 * Write a JSON file. A file that exists but cannot be read is never replaced: it may be
 * the only copy of something, and a person can still repair it by hand.
 */
export function writeJson(path: string, value: unknown): Promise<void> {
  return enqueue(async () => {
    const before = await readJson(path);
    if (before.state === "unreadable") {
      throw new Error(`${path} can't be read, so Lattice left it alone (${before.error}).`);
    }
    await writeAtomic(path, JSON.stringify(value));
  });
}

/**
 * Write a file that holds a secret (the webhook address): the same safe write, with the file
 * readable and writable by its owner only (mode 0600) where the OS supports it. Unlike
 * `writeJson` it replaces a file that can't be parsed, because it is only ever written on the
 * owner's explicit request and holds nothing but what they typed.
 */
export function writeSecret(path: string, value: unknown): Promise<void> {
  return enqueue(() => writeAtomic(path, JSON.stringify(value), 0o600));
}

/** Delete a file (it is fine if it is already gone). */
export function removeFile(path: string): Promise<void> {
  return enqueue(() => rm(path, { force: true }));
}

/** Write a text file whole (a watch run's output), the same safe way as JSON. */
export function writeText(path: string, text: string): Promise<void> {
  return enqueue(() => writeAtomic(path, text));
}

/** Keep only the newest `keep` run outputs of a watch. */
export async function pruneOutputs(watch: string, keep: number): Promise<void> {
  const dir = join(dataDir(), "output", safeId(watch));
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  const files = await Promise.all(
    names
      .filter((n) => /^[a-f0-9]{16}\.(ndjson|xml)$/.test(n))
      .map(async (n) => ({ n, t: (await stat(join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })),
  );
  files.sort((a, b) => b.t - a.t);
  for (const f of files.slice(keep)) {
    await enqueue(() => rm(join(dir, f.n), { force: true }));
  }
}

/** Keep `path.bak` equal to `path`, once `path` is known to be good. */
export function refreshBackup(path: string): Promise<void> {
  return enqueue(async () => {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      return;
    }
    const backup = await readFile(`${path}.bak`, "utf8").catch(() => null);
    if (backup !== text) await writeAtomic(`${path}.bak`, text);
  });
}

// ---------------------------------------------------------------- logs

const LOG_MAX = 2_000_000;

/**
 * Add one JSON line to a log. A last line cut short by a crash gets a newline first, so
 * the next entry starts on a line of its own.
 */
export function appendLine(path: string, entry: unknown): Promise<void> {
  return enqueue(async () => {
    await mkdir(dirname(path), { recursive: true });
    let lead = "";
    try {
      const file = await open(path, "r");
      try {
        const { size } = await file.stat();
        if (size > 0) {
          const last = Buffer.alloc(1);
          await file.read(last, 0, 1, size - 1);
          if (last[0] !== 10) lead = "\n";
        }
      } finally {
        await file.close();
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    await appendFile(path, `${lead}${JSON.stringify(entry)}\n`, "utf8");
  });
}

/** Every complete line of a log. A torn last line, and any line that isn't JSON, is skipped. */
export async function readLines<T = unknown>(path: string): Promise<T[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return [];
  }
  const out: T[] = [];
  const rows = text.split("\n");
  // Whatever follows the final newline was never finished.
  rows.pop();
  for (const row of rows) {
    if (!row.trim()) continue;
    try {
      out.push(JSON.parse(row) as T);
    } catch {
      /* skip */
    }
  }
  return out;
}

/** Move a log that has grown past `max` bytes aside (one copy kept), so it starts over small. */
export async function rotateIfLarge(path: string, max: number): Promise<void> {
  const size = await stat(path)
    .then((s) => s.size)
    .catch(() => 0);
  if (size > max) await enqueue(() => renameWithRetry(path, `${path}.1`).catch(() => undefined));
}

/** The general log: errors and notable events, one JSON line each, with a size limit. */
export async function logEvent(entry: Record<string, unknown>): Promise<void> {
  const path = logPath();
  try {
    await rotateIfLarge(path, LOG_MAX);
    await appendLine(path, { at: new Date().toISOString(), ...entry });
  } catch {
    /* logging must never break the monitor */
  }
}

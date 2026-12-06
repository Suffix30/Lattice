/**
 * Reading a watched folder: the BBOT scans in it, and each scan's output.json. A watch is
 * `<folder>/<scan name>/output.json` at this computer or inside a WSL distro, read the same
 * way Follow reads a file. Nothing here writes to the folder.
 */
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  DATA_FOLDER_REFUSAL,
  pointsAtDataFolder,
  WSL_DATA_GUARD,
  wslDataFolder,
} from "@/lib/scan/datafolder.server";
import { followFile, resolveLocalFolder } from "@/lib/scan/fileread.server";
import { capture, findLocation } from "@/lib/scan/locations.server";

export type RunFile = {
  /** The scan's folder name inside the watched folder. */
  dir: string;
  /** The file's path at its location. */
  path: string;
  size: number;
  /** Milliseconds. */
  mtime: number;
};

/** Most scan folders one watch looks at. */
const MAX_DIRS = 5000;
/** How much of the end of a file is read to find its closing SCAN event. */
const TAIL_WINDOW = 1_048_576;

const LIST_WSL = [
  'f=$1; DATA=$2; case $f in "~") f=$HOME ;; "~/"*) f=$HOME/${f#"~/"} ;; esac',
  '[ -d "$f" ] || { echo "missing" >&2; exit 3; }',
  WSL_DATA_GUARD,
  'cd "$f" || exit 5',
  'for d in */; do d=${d%/}; [ -f "$d/output.json" ] && stat -c "%s %Y %n" -- "$d/output.json"; done',
  "exit 0",
].join("\n");

export async function listRunFiles(location: string, folder: string): Promise<RunFile[]> {
  if (location === "local") {
    return listLocal(await resolveLocalFolder(folder), folder);
  }
  const loc = await findLocation(location);
  if (pointsAtDataFolder(folder)) throw new Error(DATA_FOLDER_REFUSAL);
  if (loc.kind === "wsl") return listWsl(loc.name, folder);
  throw new Error("A watch reads a folder on this PC or in a WSL distro.");
}

/**
 * The scans in a folder on this PC. A scan folder or an output.json that is a link is left
 * out: following it could lead to a network share or out of the folder, and `lstat` does not
 * follow it. (Following a file is checked again, on its real path, whenever it is read.)
 */
export async function listLocal(root: string, folder = root): Promise<RunFile[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new Error(
      code === "ENOENT"
        ? `There is no folder at ${folder}.`
        : `Lattice can't read the folder ${folder} (${code ?? "error"}).`,
    );
  }
  const out: RunFile[] = [];
  for (const entry of entries.slice(0, MAX_DIRS)) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name, "output.json");
    try {
      if (!(await lstat(join(root, entry.name))).isDirectory()) continue;
      const st = await lstat(path);
      if (st.isFile()) out.push({ dir: entry.name, path, size: st.size, mtime: st.mtimeMs });
    } catch {
      /* no output.json in this folder yet */
    }
  }
  return out;
}

async function listWsl(distro: string, folder: string): Promise<RunFile[]> {
  const res = await capture(
    "wsl",
    ["-d", distro, "-e", "bash", "-c", LIST_WSL, "bash", folder, wslDataFolder() ?? ""],
    30_000,
  );
  if (res.code !== 0) {
    throw new Error(
      /datafolder/.test(res.err)
        ? DATA_FOLDER_REFUSAL
        : /missing/.test(res.err)
          ? `There is no folder at ${folder} in ${distro}.`
          : `Lattice couldn't read ${folder} in ${distro}.`,
    );
  }
  const base = folder.replace(/\/+$/, "");
  const out: RunFile[] = [];
  for (const line of res.out.split("\n")) {
    const m = line.trim().match(/^(\d+) (\d+) (.+)\/output\.json$/);
    if (!m) continue;
    out.push({
      dir: m[3],
      path: `${base}/${m[3]}/output.json`,
      size: Number(m[1]),
      mtime: Number(m[2]) * 1000,
    });
    if (out.length >= MAX_DIRS) break;
  }
  return out;
}

/** What the end of a scan file says: the status of its last SCAN event, and its id. */
export async function probeRun(
  location: string,
  file: RunFile,
): Promise<{ status?: string; id?: string }> {
  const tail = await followFile(location, file.path, Math.max(0, file.size - TAIL_WINDOW), false);
  let found: { status?: string; id?: string } = {};
  for (const raw of tail.text.split("\n")) {
    const line = raw.trim();
    if (!/^\{\s*"type"\s*:\s*"SCAN"/i.test(line)) continue;
    try {
      const event = JSON.parse(line) as { id?: unknown; data?: { id?: unknown; status?: unknown } };
      const data = event.data && typeof event.data === "object" ? event.data : {};
      const status = typeof data.status === "string" ? data.status.trim().toUpperCase() : undefined;
      const id =
        typeof data.id === "string" ? data.id : typeof event.id === "string" ? event.id : undefined;
      found = { status, id: id ?? found.id };
    } catch {
      /* a line cut off by the window */
    }
  }
  return found;
}

/** Feed a whole scan file, a read at a time, to `onText`. */
export async function readWhole(
  location: string,
  file: RunFile,
  onText: (text: string) => void,
): Promise<void> {
  let offset = 0;
  let skip = false;
  for (let i = 0; i < 4000; i++) {
    const tail = await followFile(location, file.path, offset, skip);
    if (tail.reset && offset > 0) throw new Error("The file changed while it was being read.");
    if (tail.text) onText(tail.text);
    offset = tail.offset;
    skip = tail.skip;
    if (!tail.more) return;
  }
  throw new Error("The file is too large to read.");
}

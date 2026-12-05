/**
 * Lattice's own data folder is never read as a scan. Follow and the folder watches read any
 * .json file they are pointed at, and the data folder holds the webhook address, the launch
 * key and every watch's history. The check is made on the real path (so a link or `..` can't
 * get round it), on this computer and, for WSL, on the path the distro sees the Windows folder
 * under (`/mnt/c/...`).
 */
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { dataDir } from "@/lib/monitor/disk.server";

export const DATA_FOLDER_REFUSAL =
  "That is inside Lattice's own data folder, which holds its settings and is never read as a scan.";

/** Windows and macOS file systems ignore case; Linux does not. */
const CASELESS = process.platform === "win32" || process.platform === "darwin";

/** Whether `child` is `parent` or lies inside it. Both are absolute and already resolved. */
export function isInside(child: string, parent: string, caseless = CASELESS): boolean {
  const c = caseless ? child.toLowerCase() : child;
  const p = caseless ? parent.toLowerCase() : parent;
  const rel = relative(p, c);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

async function real(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    // A file or folder that isn't there yet has no links to follow.
    return resolve(path);
  }
}

/** Throws when a path on this computer is the data folder or anything inside it. */
export async function refuseDataFolder(path: string): Promise<void> {
  const [file, data] = await Promise.all([real(expandHome(path)), real(dataDir())]);
  if (isInside(file, data)) throw new Error(DATA_FOLDER_REFUSAL);
}

/**
 * The data folder as a WSL distro sees it (`C:\Users\me\.lattice` → `/mnt/c/Users/me/.lattice`),
 * or null where there is no such view (not Windows, or a path with no drive letter).
 */
export function wslDataFolder(win: string = dataDir(), platform = process.platform): string | null {
  if (platform !== "win32") return null;
  const m = resolve(win).match(/^([a-zA-Z]):[\\/](.*)$/);
  if (!m) return null;
  const rest = m[2].replace(/\\/g, "/").replace(/\/+$/, "");
  return `/mnt/${m[1].toLowerCase()}${rest ? `/${rest}` : ""}`;
}

/**
 * True when a path given to a WSL distro plainly points at the Windows data folder. The
 * distro's own shell script repeats the check on the real path, after links are followed.
 */
export function pointsAtDataFolder(
  path: string,
  wslData: string | null = wslDataFolder(),
): boolean {
  if (!wslData) return false;
  const parts: string[] = [];
  for (const p of path.trim().replace(/\\/g, "/").split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  const clean = `/${parts.join("/")}`.toLowerCase();
  const data = wslData.toLowerCase();
  return clean === data || clean.startsWith(`${data}/`);
}

/**
 * The shell lines that do the same check inside the distro, on the real path. They need `f`
 * (the path) and `DATA` (the data folder as the distro sees it, empty where there is none).
 */
export const WSL_DATA_GUARD = [
  'if [ -n "$DATA" ]; then',
  '  real=$(readlink -f -- "$f" 2>/dev/null)',
  '  lr=$(printf %s "$real" | tr A-Z a-z); ld=$(printf %s "$DATA" | tr A-Z a-z)',
  '  case "$lr/" in "$ld"/*) echo "datafolder" >&2; exit 7 ;; esac',
  "fi",
].join("\n");

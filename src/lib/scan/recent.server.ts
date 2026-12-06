/**
 * "Recent scans" for Follow: the BBOT scans in BBOT's own scans folder (`~/.bbot/scans`), on
 * this PC or inside a WSL distro, newest first. Only `<scan>/output.json` directly inside that
 * folder is listed; nothing else is read, and nothing is written.
 */
import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { refuseDataFolder, WSL_DATA_GUARD, wslDataFolder } from "@/lib/scan/datafolder.server";
import { capture, findLocation } from "@/lib/scan/locations.server";
import { isNetworkPath, NETWORK_REFUSAL } from "@/lib/scan/pathrules";
import { BBOT_SCANS, isScanName, newestFirst, readWslListing } from "@/lib/scan/recent";
import type { RecentScan } from "@/lib/scan/types";

/** Most folders looked at, however many scans BBOT has kept. */
const MAX_DIRS = 5000;

/** The recent scans at a location: "local", or a WSL distro by its id. */
export async function listRecentScans(location: string): Promise<RecentScan[]> {
  if (location === "local") return recentLocal(join(homedir(), ...BBOT_SCANS));
  const loc = await findLocation(location);
  if (loc.kind !== "wsl") throw new Error("Recent scans are listed on this PC or in a WSL distro.");
  return recentWsl(loc.name);
}

/**
 * The scans in a BBOT scans folder on this PC. A folder that is not there (BBOT has not run
 * yet) is an empty list. A scan folder or output.json that is a link is left out: `lstat`
 * does not follow it, so a link to a share or to another folder is never touched.
 */
export async function recentLocal(root: string): Promise<RecentScan[]> {
  // The check comes before anything touches the path (a home folder on a network share).
  if (isNetworkPath(root)) throw new Error(NETWORK_REFUSAL);
  let real: string;
  try {
    real = await realpath(root);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw new Error("Lattice can't read BBOT's scans folder.");
  }
  if (isNetworkPath(real)) throw new Error(NETWORK_REFUSAL);
  await refuseDataFolder(real);
  let entries;
  try {
    entries = await readdir(real, { withFileTypes: true });
  } catch {
    throw new Error("Lattice can't read BBOT's scans folder.");
  }
  const found: RecentScan[] = [];
  for (const entry of entries.slice(0, MAX_DIRS)) {
    if (!entry.isDirectory() || !isScanName(entry.name)) continue;
    try {
      if (!(await lstat(join(real, entry.name))).isDirectory()) continue;
      const st = await lstat(join(real, entry.name, "output.json"));
      if (!st.isFile()) continue;
      found.push({
        name: entry.name,
        path: join(root, entry.name, "output.json"),
        size: st.size,
        mtime: st.mtimeMs,
      });
    } catch {
      /* no output.json in this folder (yet) */
    }
  }
  return newestFirst(found);
}

/**
 * Inside a distro: print `<bytes> <mtime> <scan>/output.json` for each scan folder, newest
 * first. The data folder as the distro sees it is the only argument; the scans folder is
 * under $HOME, so no path of the user's is in the script.
 */
const LIST_RECENT_WSL = [
  "DATA=$1; f=$HOME/.bbot/scans",
  '[ -d "$f" ] || exit 0',
  WSL_DATA_GUARD,
  'cd "$f" || exit 5',
  'for d in */; do d=${d%/}; [ -L "$d" ] && continue; [ -f "$d/output.json" ] && [ ! -L "$d/output.json" ] && stat -c "%s %Y %n" -- "$d/output.json"; done | sort -k2,2nr | head -n 20',
  "exit 0",
].join("\n");

async function recentWsl(distro: string): Promise<RecentScan[]> {
  const res = await capture(
    "wsl",
    ["-d", distro, "-e", "bash", "-c", LIST_RECENT_WSL, "bash", wslDataFolder() ?? ""],
    30_000,
  );
  if (res.code !== 0) throw new Error(`Lattice couldn't read BBOT's scans folder in ${distro}.`);
  return readWslListing(res.out);
}

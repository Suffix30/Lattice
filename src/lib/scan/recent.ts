/**
 * Recent BBOT scans: the pure parts of listing `~/.bbot/scans/<scan>/output.json`.
 * Nothing outside that folder is listed.
 */
import { cleanScanText } from "@/lib/text";
import type { RecentScan } from "@/lib/scan/types";

/** At most this many scans are offered. */
export const MAX_RECENT = 20;
/** Where BBOT keeps its scans unless told otherwise, below the home folder. */
export const BBOT_SCANS = [".bbot", "scans"] as const;

/** A scan folder name that is safe to show and to put in a path: one name, no controls. */
export function isScanName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 200 &&
    name !== "." &&
    name !== ".." &&
    !/[\\/]/.test(name) &&
    cleanScanText(name) === name
  );
}

/** Newest first, cut to what is offered. */
export function newestFirst(scans: RecentScan[]): RecentScan[] {
  return [...scans]
    .sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
    .slice(0, MAX_RECENT);
}

/**
 * What a distro's listing script printed (`<bytes> <mtime seconds> <scan>/output.json`, one
 * per line) as scans, with their path as `~/.bbot/scans/<scan>/output.json` in that distro.
 */
export function readWslListing(out: string): RecentScan[] {
  const scans: RecentScan[] = [];
  for (const line of out.split("\n")) {
    const m = line.replace(/\r$/, "").match(/^(\d+) (\d+) (.+)\/output\.json$/);
    if (!m || !isScanName(m[3])) continue;
    scans.push({
      name: m[3],
      path: `~/${BBOT_SCANS.join("/")}/${m[3]}/output.json`,
      size: Number(m[1]),
      mtime: Number(m[2]) * 1000,
    });
  }
  return newestFirst(scans);
}

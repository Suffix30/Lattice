/**
 * Web page screenshots: what the page and the server share. Nothing here is taken unless
 * someone asks: by picking hosts (the table's ticked rows, or a host's details) or by
 * naming the pages a scan watch should capture (`screenshots` in config.json). A page is only
 * kept again when it looks different from the last one kept, so a quiet site costs one image.
 */

/** Pages one request may ask for. */
export const MAX_SHOT_URLS = 25;
/** Bits of the 256-bit look hash that must differ before a page "looks different". */
export const CHANGED_BITS = 20;

export type ShotVersion = {
  /** When it was taken (ISO time). */
  at: string;
  /** The look hash: 64 hex digits, a 16×16 grey thumbnail, one bit a cell. */
  hash: string;
  /** The page's HTTP status, when it answered. */
  status?: number;
  title?: string;
  /** Size of the image file in bytes. */
  bytes: number;
};

export type ShotEntry = {
  url: string;
  /** When Lattice last looked at the page, kept or not. */
  checkedAt: string;
  /** Kept images, oldest first. */
  versions: ShotVersion[];
  /** What went wrong the last time, when it did. */
  problem?: string;
};

export type ShotState = "new" | "changed" | "same" | "failed" | "refused";

export type ShotResult = {
  url: string;
  state: ShotState;
  /** Why it failed or was refused, or what was held back (requests to other hosts). */
  note?: string;
};

export type ShotReport = {
  results: ShotResult[];
  /** Pages not reached before the time ran out. */
  notReached: number;
};

/** How many bits two look hashes differ by. */
export function hashDistance(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  let bits = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      bits += x & 1;
      x >>= 1;
    }
  }
  return bits;
}

/** Does a new look differ enough from the last one kept to keep it too? */
export function looksDifferent(before: string | undefined, now: string): boolean {
  return !before || hashDistance(before, now) >= CHANGED_BITS;
}

/**
 * A web origin Lattice may load: http or https, a host name or IPv4 address, an optional port,
 * nothing else. Returns the tidy form (`https://www.example.com:8443`) or null.
 */
export function shotUrl(text: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!/^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  }
  const path = u.pathname === "/" ? "" : u.pathname;
  return `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}${path}`;
}

/**
 * Does a host name match a pattern from a watch's `screenshots` list? `*` alone matches
 * everything; `*.app.example` matches the names under app.example; `admin.*` matches names
 * that start with `admin.`; anything else must match the whole name.
 */
export function matchesPattern(host: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  const h = host.toLowerCase();
  if (!p) return false;
  if (p === "*") return true;
  if (p.startsWith("*.")) return h.endsWith(p.slice(1));
  if (p.endsWith(".*")) return h.startsWith(p.slice(0, -1));
  return h === p;
}

/** The pages to take from a list of web origins: tidy, no repeats, those a pattern matches. */
export function pickUrls(web: string[], patterns?: string[]): string[] {
  const out = new Set<string>();
  for (const w of web) {
    const url = shotUrl(w);
    if (!url) continue;
    const host = new URL(url).hostname;
    if (patterns && !patterns.some((p) => matchesPattern(host, p))) continue;
    out.add(url);
  }
  return [...out];
}

/** One line about a report, for the page and the run log. */
export function reportText(r: ShotReport): string {
  const count = (s: ShotState) => r.results.filter((x) => x.state === s).length;
  const parts: string[] = [];
  const fresh = count("new");
  const changed = count("changed");
  const same = count("same");
  const failed = count("failed") + count("refused");
  if (fresh) parts.push(`${fresh} new`);
  if (changed) parts.push(`${changed} ${changed === 1 ? "looks" : "look"} different`);
  if (same) parts.push(`${same} unchanged`);
  if (failed) parts.push(`${failed} not taken`);
  if (r.notReached) parts.push(`${r.notReached} not reached in time`);
  return parts.length ? `Screenshots: ${parts.join(", ")}.` : "No screenshots taken.";
}

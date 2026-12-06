/**
 * What a scan's command line is made of, checked and built in one place for the runner and
 * for the "Will run" line under Start, so what is shown is what runs. Nothing here touches a
 * shell: the runner hands each piece to the program as its own argument.
 */
import { bbotProgramConfig, nmapProgramArgs, type ProgramRules } from "@/lib/scan/program";
import { parseTarget, toInt, type Target } from "@/lib/scan/target";
import {
  BBOT_PRESETS,
  NMAP_PROFILES,
  NMAP_TIMING,
  type BbotPreset,
  type NmapProfile,
  type NmapTiming,
} from "@/lib/scan/types";

/** Most ports or ranges one scan may name. */
const MAX_PORT_ITEMS = 100;
/** Most entries a skip list may hold. */
export const MAX_SKIP = 200;

export type PortsCheck = { ok: true; value: string } | { ok: false; error: string };

/**
 * Ports as nmap's `-p` takes them, TCP only: numbers and ranges such as `22,80,8000-8100`.
 * Returns them tidied (no spaces, sorted by how they were given), or what is wrong.
 */
export function parsePorts(text: string): PortsCheck {
  const items = text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!items.length) return { ok: false, error: "Enter ports like 22,80,443 or 1-1024." };
  if (items.length > MAX_PORT_ITEMS)
    return { ok: false, error: `Name at most ${MAX_PORT_ITEMS} ports or ranges.` };
  for (const item of items) {
    const m = item.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
    const first = m ? Number(m[1]) : 0;
    const last = m?.[2] != null ? Number(m[2]) : first;
    if (!m || first < 1 || last > 65535 || first > last) {
      return {
        ok: false,
        error: `"${item.slice(0, 20)}" isn't a port or a range. Use numbers from 1 to 65535, like 22,80,8000-8100.`,
      };
    }
  }
  return { ok: true, value: items.join(",") };
}

/** The entries of a skip list as typed: split on commas, spaces and lines, no repeats. */
export function splitSkip(text: string | undefined): string[] {
  const out: string[] = [];
  for (const piece of (text ?? "").split(/[\s,;]+/)) {
    const item = piece.trim().toLowerCase();
    if (item && !out.includes(item)) out.push(item);
  }
  return out;
}

/** What BBOT's `-b` may be given: names, addresses, ranges (never a leading dash). */
const BLACKLIST_ENTRY = /^(?!-)[a-z0-9_.:*/-]{1,253}$/;

export type SkipCheck =
  { ok: true; exclude: string[]; blacklist: string[] } | { ok: false; error: string };

/**
 * A skip list for an engine: addresses and ranges for nmap and the built-in scanner (which
 * leave them out of the scan), names and addresses for BBOT (its blacklist).
 */
export function checkSkip(
  engine: "builtin" | "nmap" | "bbot",
  text: string | undefined,
): SkipCheck {
  const items = splitSkip(text);
  if (items.length > MAX_SKIP) return { ok: false, error: `Skip at most ${MAX_SKIP} entries.` };
  if (engine === "bbot") {
    const bad = items.find((i) => !BLACKLIST_ENTRY.test(i));
    if (bad)
      return {
        ok: false,
        error: `"${bad.slice(0, 40)}" can't be skipped: use names, addresses or ranges.`,
      };
    return { ok: true, exclude: [], blacklist: items };
  }
  const exclude: string[] = [];
  for (const item of items) {
    const parsed = parseTarget(item);
    if (!parsed.ok || parsed.target.kind === "host") {
      return {
        ok: false,
        error: `${item.slice(0, 40)}: skip addresses and ranges here (names are for BBOT).`,
      };
    }
    if (!exclude.includes(parsed.target.value)) exclude.push(parsed.target.value);
  }
  return { ok: true, exclude, blacklist: [] };
}

function range(t: Target): { first: number; last: number } | null {
  if (t.kind === "ip") return { first: toInt(t.value), last: toInt(t.value) };
  if (t.kind === "cidr") {
    const size = 2 ** (32 - t.prefix);
    const first = toInt(t.base);
    return { first, last: first + size - 1 };
  }
  return null;
}

/** Is every address of this target on the skip list, so there would be nothing to scan? */
export function skipCoversTarget(target: Target, exclusions: string[]): boolean {
  const mine = range(target);
  if (!mine) return false;
  return exclusions.some((text) => {
    const parsed = parseTarget(text);
    const theirs = parsed.ok ? range(parsed.target) : null;
    return theirs != null && theirs.first <= mine.first && theirs.last >= mine.last;
  });
}

export type NmapOptions = {
  profile: NmapProfile;
  ports?: string;
  timing?: NmapTiming;
  targets: Target[];
  iface?: string;
  exclusions: string[];
  program?: ProgramRules;
};

/** Does this nmap profile run scripts (and so read web pages)? */
export function nmapRunsScripts(profile: NmapProfile): boolean {
  return (NMAP_PROFILES[profile] ?? NMAP_PROFILES.quick).args.some((a) => a === "--script");
}

/** nmap's arguments: the profile, with the person's ports and timing in place of its own. */
export function nmapArgs(o: NmapOptions): string[] {
  const profile = NMAP_PROFILES[o.profile] ?? NMAP_PROFILES.quick;
  const args: string[] = [];
  const base: readonly string[] = profile.args;
  for (let i = 0; i < base.length; i++) {
    const a = base[i];
    if (a === "-T4" && o.timing) args.push(NMAP_TIMING[o.timing].flag);
    else if (o.ports && a === "-F") args.push("-p", o.ports);
    else if (o.ports && a === "--top-ports") {
      args.push("-p", o.ports);
      i += 1;
    } else args.push(a);
  }
  args.push(...nmapProgramArgs(o.program, nmapRunsScripts(o.profile)));
  args.push("--stats-every", "3s", "-oX", "-");
  if (o.targets.every((t) => t.kind !== "cidr")) args.push("-Pn");
  if (o.iface) args.push("-e", o.iface);
  if (o.exclusions.length) args.push("--exclude", o.exclusions.join(","));
  // "--" ends nmap's options: nothing after it is read as a flag.
  args.push("--", ...o.targets.map((t) => t.value));
  return args;
}

export function bbotArgs(o: {
  targets: Target[];
  preset: BbotPreset;
  blacklist: Iterable<string>;
  scanName: string;
  program?: ProgramRules;
}): string[] {
  const preset = BBOT_PRESETS[o.preset] ?? BBOT_PRESETS["subdomain-enum"];
  const args = [
    "-t",
    ...o.targets.map((t) => t.value),
    "-p",
    ...preset.presets,
    "-y",
    "--json",
    "-n",
    o.scanName,
  ];
  const blacklist = [...o.blacklist];
  if (blacklist.length) args.push("-b", ...blacklist);
  const config = bbotProgramConfig(o.program);
  if (config.length) args.push("-c", ...config);
  return args;
}

/** A command as one line to read, with anything that needs quoting quoted. */
export function showCommand(cmd: string, args: string[]): string {
  const quote = (a: string) =>
    /^[\w@%+=:,./-]+$/.test(a) ? a : "'" + a.replace(/'/g, "'\\''") + "'";
  return [cmd, ...args].map(quote).join(" ");
}

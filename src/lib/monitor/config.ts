/**
 * The watch settings in config.json (or LATTICE_WATCHES), read through one schema every time
 * they are loaded. A watch that doesn't pass is left out and the reason is reported; it is
 * never run. Two kinds of watch share the list, told apart by `source.kind`:
 *
 *   { "name": "Scans folder", "source": { "kind": "files", "location": "wsl:lab-distro", "folder": "~/.bbot/scans" } }
 *   { "name": "Lab", "source": { "kind": "scan", "location": "local", "engine": "nmap",
 *     "targets": ["127.0.0.1"], "every": "6h" } }
 *
 * A folder watch written the Release 1 way, `{ "location": …, "folder": … }`, still reads.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { parseHeader, rateProblem, tidyProgram, type ProgramRules } from "@/lib/scan/program";
import {
  bbotPreset,
  DISTRO,
  engine,
  INTERFACE,
  locationId,
  nmapProfile,
  sshUser,
  targetText,
} from "@/lib/scan/schema";
import { parseQuiet, type Quiet } from "@/lib/monitor/quiet";
import { MIN_PREFIX, parseTarget } from "@/lib/scan/target";
import type { Engine } from "@/lib/scan/types";

export type FolderWatch = {
  kind: "files";
  id: string;
  name: string;
  location: string;
  folder: string;
};

export type ScanWatch = {
  kind: "scan";
  id: string;
  name: string;
  location: string;
  sshUser?: string;
  /** For This PC on Windows: the WSL distro its Linux-only tool runs through. */
  via?: string;
  engine: Engine;
  targets: string[];
  profile?: string;
  everyMs: number;
  timeLimitMs: number;
  blacklist: string[];
  /** A stopped VirtualBox VM may be started for this watch. */
  startVm: boolean;
  /** The network interface that must be up at run start; nmap sends from it (`-e`). */
  iface?: string;
  /** Addresses and ranges nmap leaves out of the scan (`--exclude`). */
  exclude: string[];
  /** A window of the day (the computer's time) in which no scan of this watch starts. */
  quiet?: Quiet;
  /** The window as it was written, to show back. */
  quietText?: string;
  /** The program's rate and header, sent as a hand scan's are (see program.ts). */
  program?: ProgramRules;
  /** Also run just after the target usually changes, once a rhythm is known (rhythm.ts). */
  rhythm: boolean;
  /** Names whose web pages get a screenshot after each finished run (src/lib/shots). */
  screenshots: string[];
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const MIN_EVERY: Record<Engine, number> = {
  builtin: 5 * MINUTE,
  nmap: 5 * MINUTE,
  bbot: HOUR,
};
export const DEFAULT_TIME_LIMIT: Record<Engine, number> = {
  builtin: 20 * MINUTE,
  nmap: 30 * MINUTE,
  bbot: 2 * HOUR,
};
const MAX_EVERY = 30 * 24 * HOUR;
const MAX_TIME_LIMIT = 24 * HOUR;

/** "90m", "6h", "1d" or a number of minutes, as milliseconds; null when it isn't one. */
export function parseDuration(value: string | number): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value * MINUTE : null;
  const m = value
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(m|min|h|d)$/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "d" ? 24 * HOUR : m[2] === "h" ? HOUR : MINUTE);
  return n > 0 ? Math.round(n) : null;
}

const durationText = z.union([z.string().max(20), z.number()]);
const FOLDER_LOCATION = /^(local|wsl:[\w.-]{1,64})$/i;
const NAME = z.string().trim().min(1).max(80);

const filesSource = z
  .object({
    kind: z.literal("files"),
    location: z
      .string()
      .trim()
      .regex(FOLDER_LOCATION, 'The location must be "local" or "wsl:<distro>".')
      .default("local"),
    folder: z.string().trim().min(1, "The folder is empty.").max(1024),
  })
  .strict();

const scanSource = z
  .object({
    kind: z.literal("scan"),
    location: locationId,
    sshUser: sshUser.optional(),
    via: z.string().regex(DISTRO).optional(),
    engine,
    targets: z.array(targetText).min(1).max(32),
    profile: z.string().max(40).optional(),
    every: durationText,
    timeLimit: durationText.optional(),
    blacklist: z
      .array(z.string().regex(/^(?!-)[a-z0-9_.*-]{1,253}$/i, "Not a name BBOT can leave out."))
      .max(200)
      .optional(),
    startVm: z.boolean().optional(),
    interface: z.string().regex(INTERFACE).optional(),
    exclude: z.array(targetText).max(200).optional(),
    quietHours: z.string().max(20).optional(),
    rhythm: z.boolean().optional(),
    screenshots: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(
            /^(\*|\*\.[a-z0-9_.-]+|[a-z0-9_-][a-z0-9_.-]*\.\*|[a-z0-9_.-]+)$/,
            'Write a name, "*.name", "name.*" or "*".',
          ),
      )
      .max(50)
      .optional(),
    rate: z.number().optional(),
    header: z.string().max(270).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const say = (message: string, path: string) =>
      ctx.addIssue({ code: "custom", message, path: [path] });
    s.targets.forEach((text, i) => {
      const parsed = parseTarget(text);
      if (!parsed.ok) return say(parsed.error, `targets.${i}`);
      const t = parsed.target;
      if (t.kind === "cidr" && t.prefix < MIN_PREFIX[s.engine])
        say(
          `${t.value} is too wide for ${s.engine}. Use /${MIN_PREFIX[s.engine]} or smaller.`,
          `targets.${i}`,
        );
    });
    if (s.engine === "builtin" && s.targets.length > 1)
      say("The built-in scanner takes one target per watch.", "targets");
    if (s.profile != null) {
      const ok =
        s.engine === "nmap"
          ? nmapProfile.safeParse(s.profile).success
          : s.engine === "bbot"
            ? bbotPreset.safeParse(s.profile).success
            : false;
      if (!ok) say(`"${s.profile}" isn't a ${s.engine} profile Lattice offers.`, "profile");
    }
    const every = parseDuration(s.every);
    if (every == null) say('Write how often as "30m", "6h" or "1d".', "every");
    else if (every < MIN_EVERY[s.engine])
      say(
        `A ${s.engine} watch runs at most every ${MIN_EVERY[s.engine] / MINUTE} minutes.`,
        "every",
      );
    else if (every > MAX_EVERY) say("Run a watch at least once a month.", "every");
    if (s.timeLimit != null) {
      const limit = parseDuration(s.timeLimit);
      if (limit == null || limit < MINUTE || limit > MAX_TIME_LIMIT)
        say("The time limit must be between 1 minute and 24 hours.", "timeLimit");
    }
    const kind = s.location.split(":")[0].toLowerCase();
    if (kind === "vbox" && !s.sshUser)
      say("A VM watch needs the VM's login name (sshUser).", "sshUser");
    if (kind !== "vbox" && s.sshUser) say("Only a VM watch takes a login name.", "sshUser");
    if (kind !== "vbox" && s.startVm) say("Only a VM watch can start a VM.", "startVm");
    if (kind !== "local" && s.via) say("Only a This PC watch runs through another distro.", "via");
    if (s.engine !== "bbot" && s.blacklist?.length)
      say("Only BBOT takes a blacklist.", "blacklist");
    if (s.exclude?.length) {
      if (s.engine !== "nmap") say("Only nmap takes an exclusion list.", "exclude");
      s.exclude.forEach((text, i) => {
        const parsed = parseTarget(text);
        if (!parsed.ok) return say(parsed.error, `exclude.${i}`);
        if (parsed.target.kind === "host")
          say("Leave out addresses or ranges, not names.", `exclude.${i}`);
      });
    }
    if (s.quietHours != null && !parseQuiet(s.quietHours))
      say('Write quiet hours as "22:00-07:00", in this computer\'s time.', "quietHours");
    const rate = rateProblem(s.rate);
    if (rate) say(rate, "rate");
    if (s.header != null) {
      const header = parseHeader(s.header);
      if (!header.ok) say(header.error, "header");
    }
  });

const watchItem = z.preprocess(
  // A Release 1 folder watch: location and folder at the top.
  (v) =>
    v && typeof v === "object" && !Array.isArray(v) && !("source" in v)
      ? {
          name: (v as Record<string, unknown>).name,
          source: {
            kind: "files",
            location: (v as Record<string, unknown>).location ?? "local",
            folder: (v as Record<string, unknown>).folder ?? "",
          },
        }
      : v,
  z.object({
    name: NAME.optional(),
    source: z.discriminatedUnion("kind", [filesSource, scanSource]),
  }),
);

export type ParsedWatches = { folders: FolderWatch[]; scans: ScanWatch[]; problems: string[] };

/** A folder watch's id: made here from where it looks, so a settings file can never name a path. */
export function watchId(location: string, folder: string): string {
  return createHash("sha256")
    .update(`${location.toLowerCase()}\n${folder}`)
    .digest("hex")
    .slice(0, 16);
}

/** A scan watch's id, from what it scans and where. Changing those starts a new history. */
export function scanWatchId(s: {
  location: string;
  engine: string;
  profile?: string;
  targets: string[];
}): string {
  const targets = [...new Set(s.targets.map((t) => t.trim().toLowerCase()))].sort().join(",");
  return createHash("sha256")
    .update(`scan\n${s.location.toLowerCase()}\n${s.engine}\n${s.profile ?? ""}\n${targets}`)
    .digest("hex")
    .slice(0, 16);
}

function issueText(e: z.ZodError): string {
  const first = e.issues[0];
  const at = first?.path.filter((p) => p !== "source").join(".");
  return `${at ? `${at}: ` : ""}${first?.message ?? "not valid"}`;
}

/** Every watch in the list that passes, and a plain reason for each one that doesn't. */
export function parseWatches(list: unknown): ParsedWatches {
  const out: ParsedWatches = { folders: [], scans: [], problems: [] };
  if (list == null) return out;
  if (!Array.isArray(list)) {
    out.problems.push("watches must be a list, so none were read.");
    return out;
  }
  const seen = new Set<string>();
  list.forEach((item, i) => {
    const parsed = watchItem.safeParse(item);
    const label =
      item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string"
        ? `Watch ${i + 1} (${String((item as { name: string }).name).slice(0, 40)})`
        : `Watch ${i + 1}`;
    if (!parsed.success) {
      out.problems.push(`${label} was left out: ${issueText(parsed.error)}`);
      return;
    }
    const { name, source } = parsed.data;
    if (source.kind === "files") {
      const id = watchId(source.location, source.folder.slice(0, 1024));
      if (seen.has(id)) return;
      seen.add(id);
      const leaf =
        source.folder
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .pop() || source.folder;
      out.folders.push({
        kind: "files",
        id,
        name: name ?? leaf,
        location: source.location,
        folder: source.folder,
      });
      return;
    }
    const targets = source.targets.map((t) => t.trim().toLowerCase());
    const id = scanWatchId({ ...source, targets });
    if (seen.has(id)) {
      out.problems.push(`${label} repeats an earlier watch, so it was left out.`);
      return;
    }
    seen.add(id);
    out.scans.push({
      kind: "scan",
      id,
      name: name ?? `${source.engine} ${targets.join(", ")}`.slice(0, 80),
      location: source.location,
      sshUser: source.sshUser,
      via: source.via,
      engine: source.engine,
      targets,
      profile: source.profile,
      everyMs: parseDuration(source.every)!,
      timeLimitMs:
        source.timeLimit != null
          ? parseDuration(source.timeLimit)!
          : DEFAULT_TIME_LIMIT[source.engine],
      blacklist: source.blacklist ?? [],
      startVm: source.startVm ?? false,
      iface: source.interface,
      exclude: [...new Set((source.exclude ?? []).map((t) => t.trim().toLowerCase()))],
      quiet: source.quietHours ? (parseQuiet(source.quietHours) ?? undefined) : undefined,
      quietText: source.quietHours?.trim() || undefined,
      program: tidyProgram({ rate: source.rate, header: source.header }),
      rhythm: source.rhythm ?? false,
      screenshots: [...new Set(source.screenshots ?? [])],
    });
  });
  return out;
}

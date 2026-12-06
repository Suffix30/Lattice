/**
 * The one description of what a scan may be asked to do, used by the page's request, by the
 * watch settings in config.json, and again inside the runner before anything starts.
 */
import { z } from "zod";
import { MAX_RATE, parseHeader } from "@/lib/scan/program";
import {
  BBOT_PRESETS,
  NMAP_PROFILES,
  NMAP_TIMING,
  type BbotPreset,
  type NmapProfile,
  type NmapTiming,
} from "@/lib/scan/types";

export const LOCATION_ID = /^(local|wsl:[\w.-]{1,64}|vbox:[0-9a-f-]{36})$/i;
export const SSH_USER = /^[a-z_][a-z0-9_.-]{0,31}$/i;
/** A WSL distro's name, as `wsl -l` prints it. */
export const DISTRO = /^[\w.-]{1,64}$/;
/** A network interface's name on Linux, Windows or macOS (no spaces, no shell characters). */
export const INTERFACE = /^[\w.:@-]{1,64}$/;

export const locationId = z.string().regex(LOCATION_ID);
export const sshUser = z.string().regex(SSH_USER);
export const engine = z.enum(["builtin", "nmap", "bbot"]);
export const nmapProfile = z.enum(Object.keys(NMAP_PROFILES) as [NmapProfile, ...NmapProfile[]]);
export const bbotPreset = z.enum(Object.keys(BBOT_PRESETS) as [BbotPreset, ...BbotPreset[]]);
export const nmapTiming = z.enum(Object.keys(NMAP_TIMING) as [NmapTiming, ...NmapTiming[]]);
/** Ports as typed ("22,80,8000-8100"); parsePorts decides whether they are ports. */
export const portsText = z.string().max(200);
/** Skip entries as typed, separated by commas or spaces; the runner checks each one. */
export const skipText = z.string().max(4000);
/** A target as typed; parseTarget decides whether it is one. */
export const targetText = z.string().min(1).max(260);
/** Scope rules as typed in the page (the same limit the page keeps them to). */
export const scopeRulesText = z.string().max(20_000);

/** A program's rate and header (see program.ts). Kept here so the page never loads zod. */
export const programSchema = z
  .object({
    rate: z.number().int().min(1).max(MAX_RATE).optional(),
    header: z.string().max(270).optional(),
  })
  .refine((p) => !p.header || parseHeader(p.header).ok, {
    message: "The program's header isn't one Lattice can send.",
    path: ["header"],
  });

export const startSchema = z.object({
  location: locationId,
  sshUser: sshUser.optional(),
  engine,
  target: targetText,
  authorized: z.boolean(),
  nmapProfile: nmapProfile.optional(),
  bbotPreset: bbotPreset.optional(),
  ports: portsText.optional(),
  timing: nmapTiming.optional(),
  skip: skipText.optional(),
  iface: z.string().regex(INTERFACE).optional(),
  auto: z.boolean().optional(),
  /** The program's rate and header, kept with the set's scope rules. */
  program: programSchema.optional(),
  /** The set's scope rules as typed: the scan must stay inside them (see checkScope). */
  scopeRules: scopeRulesText.optional(),
});

/** What the runner's internal launch takes: a request's fields, plus what only watches set. */
export const launchSchema = z.object({
  location: locationId,
  sshUser: sshUser.optional(),
  engine,
  /** One or more seeds. The built-in scanner takes one. */
  targets: z.array(targetText).min(1).max(32),
  nmapProfile: nmapProfile.optional(),
  bbotPreset: bbotPreset.optional(),
  /** Names BBOT must not touch. */
  blacklist: z
    .array(z.string().regex(/^(?!-)[a-z0-9_.*-]{1,253}$/i))
    .max(200)
    .optional(),
  /** Milliseconds; the runner's default for the engine when absent. */
  timeLimitMs: z
    .number()
    .int()
    .min(60_000)
    .max(24 * 3600_000)
    .optional(),
  /** For This PC on Windows: the WSL distro a Linux-only tool runs through. */
  via: z.string().regex(DISTRO).optional(),
  /** nmap: ports to scan instead of the profile's, and a slower timing. */
  ports: portsText.optional(),
  timing: nmapTiming.optional(),
  /** Addresses and ranges nmap and the built-in scanner leave out (nmap's `--exclude`). */
  exclude: z.array(targetText).max(200).optional(),
  /** Network interface nmap must send from (`-e`). */
  iface: z.string().regex(INTERFACE).optional(),
  /** A program's rate and header (see program.ts). A watch in config.json may set it too. */
  program: programSchema.optional(),
});

export type LaunchInput = z.infer<typeof launchSchema>;

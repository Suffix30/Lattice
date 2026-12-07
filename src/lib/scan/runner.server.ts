/**
 * Local scan runner. Who may call it is checked once for every server function, in
 * src/start.ts: this computer, a localhost address, Lattice's own page, and the launch key.
 * Scans run at a location: this computer, a WSL distro, or a VirtualBox VM over SSH.
 */
import agentSource from "../../../scripts/lattice-agent.mjs?raw";
import {
  HOST_OS,
  findLocalTool,
  findLocation,
  launchAt,
  listLocations,
  MARKER,
  locationDetail,
  sshKeyInfo,
  startLocation,
  stoppedWslWith,
  type Proc,
} from "@/lib/scan/locations.server";
import { bbotKeepLine } from "@/lib/graph/bbot";
import { randomBytes } from "node:crypto";
import { MIN_PREFIX, parseTarget, type Target } from "@/lib/scan/target";
import { launchSchema, type LaunchInput } from "@/lib/scan/schema";
import { checkScope, parseScopeFile } from "@/lib/scan/scopefile";
import { headerOf, programFromRules, programNotes, tidyProgram } from "@/lib/scan/program";
import { loadScope, scopePath } from "@/lib/scan/scopefile.server";
import {
  bbotArgs,
  checkSkip,
  nmapArgs,
  nmapRunsScripts,
  parsePorts,
  showCommand,
  skipCoversTarget,
} from "@/lib/scan/command";
import { logEnd, logStart, readRunLog } from "@/lib/scan/runlog.server";
import { MONITOR_OFF, monitorOff, SCAN_OFF, scanOff } from "@/lib/scan/switches";
import { z } from "zod";
import {
  type Engine,
  type JobView,
  type LocationDetail,
  type RunLogEntry,
  type RunnerInfo,
  type ScanLocation,
  type ScopeNote,
  type SshKeyInfo,
  type StartInput,
  type StartPreview,
} from "@/lib/scan/types";

/** Characters of output kept per job. BBOT events Lattice never draws aren't kept at all. */
const MAX_OUTPUT = 32_000_000;
const LOG_LINES = 14;
const JOB_TTL = 30 * 60_000;
const TIMEOUT: Record<Engine, number> = {
  builtin: 20 * 60_000,
  nmap: 30 * 60_000,
  bbot: 2 * 60 * 60_000,
};

/** Why a scan ended, as far as the runner knows. */
export type EndReason =
  | "exited"
  | "timeout"
  | "stopped"
  | "preempted"
  | "interrupted"
  /** The network interface the scan had to send from went away mid-scan. */
  | "interface-down";

/** A scan that needs a network interface (a VPN) was asked to start without it. */
export class InterfaceDownError extends Error {}

/** How often a required interface is looked at while a scan runs, and misses before stopping. */
const IFACE_CHECK_MS = 15_000;
const IFACE_MISSES = 2;

/** What a watch learns when its scan ends. */
export type JobEnd = {
  id: string;
  state: "done" | "failed" | "stopped";
  reason: EndReason;
  exitCode: number | null;
  error?: string;
  partial: boolean;
  startedAt: number;
  endedAt: number;
  events: number;
  /** For This PC on Windows: the WSL distro the tool ran through. */
  via?: string;
  /** The scan's output, in the engine's own format. */
  output: string;
};

type Job = JobView & {
  /** The run log's line for this scan; its end is added when the scan ends. */
  logged?: boolean;
  chunks: string[];
  size: number;
  stop?: () => Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  endReason?: EndReason;
  exitCode?: number | null;
  onEnd?: (end: JobEnd) => void;
};

type Store = { jobs: Map<string, Job> };

// Survives dev-server hot reloads.
const store: Store = ((globalThis as { __latticeScan?: Store }).__latticeScan ??= {
  jobs: new Map(),
});

// ---------------------------------------------------------------- locations

export async function runnerInfo(force = false): Promise<RunnerInfo> {
  prune();
  const all = [...store.jobs.values()];
  return {
    enabled: true,
    os: HOST_OS,
    locations: await listLocations(force),
    // Watch runs are the monitor's, not the page's: the page never draws, restores or saves them.
    jobs: all.filter((j) => j.origin !== "watch").map((j) => view(j, false)),
    watchRuns: all
      .filter((j) => j.origin === "watch" && j.state === "running")
      .map((j) => ({
        location: j.location,
        watch: j.watchName ?? "A watch",
        startedAt: j.startedAt,
      })),
    scopeLock: scopePath() != null,
  };
}

export async function detailFor(
  id: string,
  sshUser: string | undefined,
  force: boolean,
): Promise<LocationDetail> {
  return locationDetail(id, sshUser, force);
}

export async function startLocationNow(id: string): Promise<void> {
  await startLocation(id);
}

export async function sshKey(create: boolean): Promise<SshKeyInfo> {
  return sshKeyInfo(create);
}

// ---------------------------------------------------------------- jobs

/** The output from character `since` on. Output is only ever appended in whole lines. */
function outputSince(job: Job, since: number): string {
  if (since <= 0) return job.chunks.join("");
  const parts: string[] = [];
  let at = 0;
  for (const chunk of job.chunks) {
    const end = at + chunk.length;
    if (end > since) parts.push(at >= since ? chunk : chunk.slice(since - at));
    at = end;
  }
  return parts.join("");
}

/**
 * `withOutput` returns all of the output; `since` returns only what came after that many
 * characters, so a running scan can be drawn as it goes without resending everything.
 */
function view(job: Job, withOutput: boolean, since?: number): JobView {
  const { chunks, size, stop, timer, logged, ...rest } = job;
  void logged;
  void chunks;
  void stop;
  void timer;
  return {
    ...rest,
    log: [...rest.log],
    outputSize: size,
    output:
      since != null
        ? outputSince(job, since)
        : withOutput || job.state !== "running"
          ? outputSince(job, 0)
          : undefined,
  };
}

function logLine(job: Job, line: string) {
  // Strip terminal colour codes from tool output.
  // eslint-disable-next-line no-control-regex
  const clean = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
  // WSL prints this on every start when systemd user sessions are off; it is harmless.
  if (!clean || /^wsl: Failed to start the systemd user session/.test(clean)) return;
  if (/^Warning: Permanently added .* to the list of known hosts/.test(clean)) return;
  job.log.push(clean.length > 220 ? `${clean.slice(0, 219)}…` : clean);
  if (job.log.length > LOG_LINES) job.log.splice(0, job.log.length - LOG_LINES);
}

function append(job: Job, text: string) {
  if (job.size >= MAX_OUTPUT) return;
  const room = MAX_OUTPUT - job.size;
  const piece = text.length > room ? text.slice(0, room) : text;
  job.chunks.push(piece);
  job.size += piece.length;
  if (job.size >= MAX_OUTPUT) {
    job.partial = true;
    logLine(job, "Output limit reached; later results are not kept.");
  }
}

function finish(job: Job, state: "done" | "failed" | "stopped", error?: string) {
  if (job.state !== "running") return;
  job.state = state;
  job.endedAt = Date.now();
  if (error) job.error = error;
  if (job.timer) clearTimeout(job.timer);
  job.stop = undefined;
  if (job.logged) {
    void logEnd({
      id: job.id,
      endedAt: job.endedAt,
      result: job.endReason === "interrupted" ? "interrupted" : state,
      reason:
        job.error ?? (job.endReason && job.endReason !== "exited" ? job.endReason : undefined),
      events: job.events,
    });
  }
  const onEnd = job.onEnd;
  job.onEnd = undefined;
  if (onEnd) {
    const output = outputSince(job, 0);
    // A watch run's output goes to disk from here; the job keeps none of it.
    if (job.origin === "watch") {
      job.chunks = [];
      job.size = 0;
    }
    try {
      onEnd({
        id: job.id,
        state,
        reason: job.endReason ?? "exited",
        exitCode: job.exitCode ?? null,
        error: job.error,
        partial: Boolean(job.partial),
        startedAt: job.startedAt,
        endedAt: job.endedAt,
        events: job.events,
        via: job.via,
        output,
      });
    } catch (e) {
      console.error("[lattice] a scan's end could not be recorded:", e);
    }
  }
}

/** The scan running at a location, if any. */
export function runningAt(location: string): JobView | undefined {
  for (const job of store.jobs.values()) {
    if (job.state === "running" && job.location === location) return view(job, false);
  }
  return undefined;
}

function prune() {
  const now = Date.now();
  for (const [id, job] of store.jobs) {
    if (job.state !== "running" && now - (job.endedAt ?? now) > JOB_TTL) store.jobs.delete(id);
  }
}

function lines(onLine: (line: string) => void) {
  let rest = "";
  return (chunk: Buffer | string) => {
    rest += chunk.toString();
    const parts = rest.split(/\r?\n/);
    rest = parts.pop() ?? "";
    for (const p of parts) onLine(p);
  };
}

const ENGINE_NAME: Record<Engine, string> = { builtin: "Built-in", nmap: "nmap", bbot: "BBOT" };

export type LaunchOpts = {
  /** A scan someone started from the Run panel, or one a watch started on its own. */
  origin: "hand" | "watch";
  watchId?: string;
  /** The watch's name, for the Run panel's "watch running here" line. */
  watchName?: string;
  /** Called once, when the scan has ended for whatever reason. */
  onEnd?: (end: JobEnd) => void;
  /** The run's marker (see launchAt); one is made when absent. */
  marker?: string;
  /** A hand scan: whether the person ticked the permission box. A scope-file rule can stand in. */
  permission?: boolean;
  /** Who started it, for the run log. Watches are always "watch". */
  by?: "you" | "monitor" | "ai";
  /**
   * Called and awaited just before the scanner starts, with where it will really run (a This
   * PC tool runs in a WSL distro): a watch writes this down first, so a scanner orphaned by a
   * crash can be found and stopped later.
   */
  beforeSpawn?: (where: { location: string; marker: string }) => Promise<void>;
  /** Called once the scanner's process id at its location is known. */
  onPid?: (pid: string) => void;
  /** A hand scan: the set's scope rules from the page. The scan must stay inside them. */
  pageRules?: string;
};

/** Extra time the location's own limit allows past Lattice's, so Lattice's stop comes first. */
const LOCATION_GRACE_SEC = 60;

/** The request from the Run panel. Who may call it was checked in src/start.ts. */
export async function startJob(input: StartInput): Promise<JobView> {
  return launch(handInput(input), {
    origin: "hand",
    permission: input.authorized,
    by: input.auto ? "monitor" : "you",
    pageRules: input.scopeRules,
  });
}

/** The Run panel's request as the runner's own launch input. */
export function handInput(input: StartInput): LaunchInput {
  const skip = checkSkip(input.engine, input.skip);
  if (!skip.ok) throw new Error(skip.error);
  return {
    location: input.location,
    sshUser: input.sshUser,
    engine: input.engine,
    targets: [input.target],
    nmapProfile: input.nmapProfile,
    bbotPreset: input.bbotPreset,
    ports: input.ports?.trim() ? input.ports : undefined,
    timing: input.timing,
    exclude: skip.exclude.length ? skip.exclude : undefined,
    blacklist: skip.blacklist.length ? skip.blacklist : undefined,
    iface: input.iface,
    // Only blanks are dropped here: a header that can't be sent is refused by launchSchema.
    program: input.program
      ? {
          rate: input.program.rate,
          header: input.program.header?.trim() ? input.program.header : undefined,
        }
      : undefined,
  };
}

/**
 * What the Run panel shows under Start: the command that would run and where, and what the
 * scope file (LATTICE_SCOPE) says about the target. Nothing is started.
 */
export async function previewJob(input: Omit<StartInput, "authorized">): Promise<StartPreview> {
  let scope: ScopeNote = { lock: false };
  try {
    const launchInput = handInput({ ...input, authorized: true });
    scope = await scopeNote(launchInput);
    const p = await plan(launchInput, {
      origin: "hand",
      cached: true,
      pageRules: input.scopeRules,
    });
    return {
      ok: true,
      command: p.display,
      where: p.viaDistro ? `${p.loc.label} (via ${p.viaDistro}, WSL)` : p.loc.label,
      scope,
      notes: p.notes,
    };
  } catch (e) {
    return { ok: false, reason: zodMessage(e), scope };
  }
}

/** What the scope file says about a hand scan's targets, when Lattice was started with one. */
async function scopeNote(input: LaunchInput): Promise<ScopeNote> {
  if (!scopePath()) return { lock: false };
  const targets = input.targets.map(parseTarget);
  const bad = targets.find((t) => !t.ok);
  // A target that isn't one is refused for that reason, not for the scope file.
  if (bad && !bad.ok) return { lock: true, covered: false, refused: false, reason: bad.error };
  const verdict = await checkAgainst(
    targets.flatMap((t) => (t.ok ? [t.target] : [])),
    input.engine,
    "scan",
  );
  return verdict.ok
    ? verdict.rule
      ? { lock: true, covered: true, rule: verdict.rule }
      : {
          lock: true,
          covered: false,
          refused: false,
          reason: "Private and local targets are always allowed.",
        }
    : { lock: true, covered: false, refused: true, reason: verdict.reason };
}

type ScopeVerdictAll =
  { ok: true; rule?: string; blacklist: string[] } | { ok: false; reason: string };

/**
 * Every target against the scope file. `rule` is set only when the file's own rules cover
 * every target (a private or local target is allowed whatever the file says, so no rule).
 */
async function checkAgainst(
  targets: Target[],
  engine: Engine,
  what: "scan" | "watch",
): Promise<ScopeVerdictAll> {
  const scope = await loadScope();
  const rules: string[] = [];
  const blacklist: string[] = [];
  let covered = targets.length > 0;
  for (const target of targets) {
    const verdict = checkScope(target, engine, scope, what);
    if (!verdict.ok) return { ok: false, reason: verdict.reason };
    blacklist.push(...(verdict.blacklist ?? []));
    if (target.private) covered = false;
    else rules.push(verdict.rule);
  }
  return { ok: true, rule: covered ? rules.join("; ") : undefined, blacklist };
}

/**
 * Every target against the set's scope rules from the page. Rules narrow what a hand scan may
 * do, never widen it: the permission tick is still needed. A rule Lattice can't read stops
 * the scan, since a mistyped exclusion must not quietly let more through.
 */
function checkPageRules(
  targets: Target[],
  engine: Engine,
  text: string,
): ScopeVerdictAll & { used: boolean } {
  // The program's @rate and @header lines are not scope rules; the page sends those apart.
  // A mistyped @header must not let a scan go out without it, so those lines count too.
  const lines = programFromRules(text);
  const own = parseScopeFile(lines.rest);
  const parsed = { rules: own.rules, problems: [...own.problems, ...lines.problems] };
  if (!parsed.rules.length && !parsed.problems.length)
    return { ok: true, blacklist: [], used: false };
  const rules = {
    rules: parsed.rules,
    problems: parsed.problems.map((p) => p.replace(" of the scope file", " of your scope rules")),
  };
  // Refused for any target, private ones too: the person meant those lines to count.
  if (rules.problems.length)
    return {
      ok: false,
      reason: `Your scope rules have a line Lattice can't read. ${rules.problems[0]} Fix it in Nodes → Scope rules.`,
      used: true,
    };
  const used: string[] = [];
  const blacklist: string[] = [];
  for (const target of targets) {
    const verdict = checkScope(target, engine, rules, "scan", "rules");
    if (!verdict.ok) return { ok: false, reason: verdict.reason, used: true };
    blacklist.push(...(verdict.blacklist ?? []));
    if (!target.private) used.push(verdict.rule);
  }
  return { ok: true, rule: used.length ? used.join("; ") : undefined, blacklist, used: true };
}

/** Everything a scan needs, decided and checked, before anything starts. */
type Plan = {
  input: LaunchInput;
  targets: Target[];
  blacklist: Set<string>;
  loc: ScanLocation;
  viaDistro?: string;
  /** Where the packets leave from. */
  sendsFrom: { id: string; sshUser?: string; label: string };
  /** The networks there, for the run log. */
  networks: string;
  cmd: string;
  args: string[];
  stdin?: string;
  /** The command as one line to read. */
  display: string;
  timeLimit: number;
  marker: string;
  /** The scope file's rule that covers the target, when it does (see checkAgainst). */
  scopeRule?: string;
  /** What to say under Start: the page's scope rule that covers it, what a tool can't do. */
  notes: string[];
};

function zodMessage(e: unknown): string {
  if (e instanceof z.ZodError) {
    const first = e.issues[0];
    return `The scan settings are not valid (${first?.path.join(".") || "input"}: ${first?.message ?? "invalid"}).`;
  }
  return e instanceof Error ? e.message : String(e);
}

async function plan(
  raw: LaunchInput,
  opts: Pick<LaunchOpts, "origin" | "watchId" | "marker" | "permission" | "pageRules"> & {
    /** For a preview: a network list from a moment ago will do, so typing doesn't probe the location. */
    cached?: boolean;
  },
): Promise<Plan> {
  if (scanOff()) throw new Error(SCAN_OFF);
  if (opts.origin === "watch" && monitorOff()) throw new Error(MONITOR_OFF);
  if (opts.origin === "watch" && !(opts.watchId && /^[a-f0-9]{16}$/.test(opts.watchId)))
    throw new Error("A watch run needs its watch.");
  let input: LaunchInput;
  try {
    input = launchSchema.parse(raw);
  } catch (e) {
    throw new Error(zodMessage(e));
  }
  prune();

  const targets: Target[] = [];
  for (const text of input.targets) {
    const parsed = parseTarget(text);
    if (!parsed.ok) throw new Error(`${text.slice(0, 80)}: ${parsed.error}`);
    const target = parsed.target;
    if (target.kind === "cidr" && target.prefix < MIN_PREFIX[input.engine]) {
      throw new Error(
        `${target.value} is too wide for this engine. Use /${MIN_PREFIX[input.engine]} or smaller.`,
      );
    }
    if (!targets.some((t) => t.value === target.value)) targets.push(target);
  }
  if (input.engine === "builtin" && targets.length > 1)
    throw new Error("The built-in scanner takes one target per scan.");
  // nmap and the built-in scanner take a list of addresses and ranges to leave out.
  const exclusions: string[] = [];
  for (const text of input.exclude ?? []) {
    if (input.engine === "bbot")
      throw new Error("BBOT takes names to skip, not an exclusion list of addresses.");
    const parsed = parseTarget(text);
    if (!parsed.ok || parsed.target.kind === "host")
      throw new Error(`${text.slice(0, 80)}: leave out an address or a range.`);
    if (!exclusions.includes(parsed.target.value)) exclusions.push(parsed.target.value);
  }
  for (const target of targets) {
    if (skipCoversTarget(target, exclusions))
      throw new Error(
        `Everything in ${target.value} is on the skip list, so there is nothing to scan.`,
      );
  }
  // Ports and a slower speed are nmap's.
  let ports: string | undefined;
  if (input.ports != null || input.timing != null) {
    if (input.engine !== "nmap") throw new Error("Ports and speed are only for nmap scans.");
  }
  if (input.ports != null) {
    const checked = parsePorts(input.ports);
    if (!checked.ok) throw new Error(checked.error);
    ports = checked.value;
  }

  // A scan that must stay inside the scope file: every watch, and a scan started by hand
  // whenever Lattice was started with one. A hand scan the file covers needs no tick.
  const blacklist = new Set(input.blacklist ?? []);
  let scopeRule: string | undefined;
  if (opts.origin === "watch" || scopePath()) {
    const verdict = await checkAgainst(
      targets,
      input.engine,
      opts.origin === "watch" ? "watch" : "scan",
    );
    if (!verdict.ok) throw new Error(verdict.reason);
    for (const name of verdict.blacklist) blacklist.add(name);
    scopeRule = verdict.rule;
  }
  const notes: string[] = [];
  if (opts.origin === "hand" && opts.pageRules?.trim()) {
    const verdict = checkPageRules(targets, input.engine, opts.pageRules);
    if (!verdict.ok) throw new Error(verdict.reason);
    for (const name of verdict.blacklist) blacklist.add(name);
    if (verdict.rule) notes.push(`Inside ${verdict.rule}.`);
  }
  if (opts.permission === false && !scopeRule)
    throw new Error("Confirm that you own this target or have permission to scan it.");
  const program = tidyProgram(input.program);
  notes.push(...programNotes(input.engine, program, nmapRunsScripts(input.nmapProfile ?? "quick")));

  const loc = await findLocation(input.location);
  // A watch run gives way to a scan started by hand; anything else holds the location.
  const holder = () =>
    [...store.jobs.values()].find(
      (j) => j.state === "running" && j.location === loc.id && j.endReason !== "preempted",
    );
  const busy = holder();
  if (busy && !(opts.origin === "hand" && busy.origin === "watch")) {
    throw new Error(
      `A scan is already running on ${loc.label}. Stop it, or pick another location.`,
    );
  }

  // "This PC" with a Linux-only tool runs it through the WSL distro that has it: the one a
  // watch names, or the first running one that has the tool.
  let viaDistro: string | undefined;
  // Where the scanner's packets leave from: the location, or the distro a This PC tool uses.
  let sendsFrom: { id: string; sshUser?: string; label: string } = {
    id: loc.id,
    sshUser: input.sshUser,
    label: loc.label,
  };
  if (loc.kind === "local" && input.via && input.engine !== "builtin") {
    const distro = await findLocation(`wsl:${input.via}`);
    const detail = await locationDetail(distro.id, undefined, false);
    if (!detail.ok) throw new Error(detail.reason);
    if (!detail.tools[input.engine].available)
      throw new Error(`${ENGINE_NAME[input.engine]} isn't installed in ${distro.name}.`);
    viaDistro = distro.name;
  } else {
    const detail = await locationDetail(loc.id, input.sshUser, false);
    if (!detail.ok) throw new Error(detail.reason);
    const tool = detail.tools[input.engine];
    // This PC on Windows: the tool may be in a WSL distro that isn't running yet.
    const asleep =
      !tool.available && loc.kind === "local" && input.engine !== "builtin"
        ? await stoppedWslWith(input.engine, !opts.cached)
        : undefined;
    if (!tool.available && !asleep)
      throw new Error(
        tool.missing ?? `${ENGINE_NAME[input.engine]} isn't available on ${loc.label}.`,
      );
    viaDistro = loc.kind === "local" ? (asleep ?? tool.via) : undefined;
  }
  if (viaDistro) sendsFrom = { id: `wsl:${viaDistro}`, label: viaDistro };
  // A required network interface must be there, with an address, when the run starts. The
  // networks are also what the run log says the scan could leave from.
  const now = await locationDetail(
    sendsFrom.id,
    sendsFrom.sshUser,
    Boolean(input.iface) && !opts.cached,
  );
  if (input.iface) {
    if (!now.ok) throw new Error(now.reason);
    if (!now.networks.some((n) => n.name === input.iface))
      throw new InterfaceDownError(
        `The network interface ${input.iface} isn't up on ${sendsFrom.label}, so the scan did not start.`,
      );
  }
  const networks = now.ok
    ? now.networks
        .slice(0, 8)
        .map((n) => `${n.name} ${n.address}${n.name === input.iface ? " (pinned)" : ""}`)
        .join(", ")
    : "";

  // What to run, as an argv array; nothing goes through a shell string on this side.
  let cmd: string;
  let args: string[];
  let stdin: string | undefined;
  let display: string;
  const timeLimit = input.timeLimitMs ?? TIMEOUT[input.engine];
  const marker =
    opts.marker && MARKER.test(opts.marker) ? opts.marker : randomBytes(8).toString("hex");
  if (input.engine === "builtin") {
    cmd = loc.kind === "local" ? process.execPath : "node";
    // The agent keeps its own time limit too, and carries the marker on its command line.
    const agentInput = {
      target: targets[0],
      run: marker,
      limitMs: timeLimit + LOCATION_GRACE_SEC * 1000,
      skip: exclusions.length ? exclusions : undefined,
      rate: program?.rate,
      header: headerOf(program) ?? undefined,
    };
    args = ["--input-type=module", "-", JSON.stringify(agentInput)];
    stdin = agentSource;
    const rules = [
      program?.rate ? `at most ${program.rate} requests a second` : "",
      headerOf(program) ? `sending ${headerOf(program)!.name}` : "",
    ].filter(Boolean);
    display = `Lattice's built-in scanner on ${targets[0].value}${
      exclusions.length ? `, skipping ${exclusions.join(", ")}` : ""
    } (ping, neighbour table, 34 common ports, web page titles${rules.length ? `; ${rules.join(", ")}` : ""})`;
  } else if (input.engine === "nmap") {
    cmd = "nmap";
    args = nmapArgs({
      profile: input.nmapProfile ?? "quick",
      ports,
      timing: input.timing,
      targets,
      iface: input.iface,
      exclusions,
      program,
    });
    display = showCommand(cmd, args);
  } else {
    cmd = "bbot";
    args = bbotArgs({
      targets,
      preset: input.bbotPreset ?? "subdomain-enum",
      blacklist,
      scanName: `lattice_${Date.now().toString(36)}`,
      program,
    });
    display = showCommand(cmd, args);
  }
  if (loc.kind === "local" && input.engine !== "builtin" && !viaDistro) {
    // Local tools may live outside PATH (pipx, Homebrew); use the path detection found.
    cmd = (await findLocalTool(cmd)) ?? cmd;
  }
  return {
    input,
    targets,
    blacklist,
    loc,
    viaDistro,
    sendsFrom,
    networks,
    cmd,
    args,
    stdin,
    display,
    timeLimit,
    marker,
    scopeRule,
    notes,
  };
}

/**
 * Start a scan. Everything a request is checked for is checked again here, whoever asks: a
 * watch's settings come from a file on disk and get no lighter treatment than the page.
 */
export async function launch(raw: LaunchInput, opts: LaunchOpts): Promise<JobView> {
  const p = await plan(raw, opts);
  const { input, targets, loc, viaDistro, sendsFrom, cmd, args, stdin, timeLimit, marker } = p;
  const holder = () =>
    [...store.jobs.values()].find(
      (j) => j.state === "running" && j.location === loc.id && j.endReason !== "preempted",
    );

  // Everything checked: now a watch run on this location makes way, to be run again later.
  const watchRun = holder();
  if (watchRun) {
    if (opts.origin !== "hand" || watchRun.origin !== "watch")
      throw new Error(`A scan is already running on ${loc.label}.`);
    watchRun.endReason = "preempted";
    logLine(
      watchRun,
      "A scan was started by hand here; this watch run stops and goes again later.",
    );
    watchRun.stop?.();
  }

  const id = `scan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const job: Job = {
    id,
    location: loc.id,
    locationLabel: loc.label,
    engine: input.engine,
    target: targets.map((t) => t.value).join(", "),
    profile:
      input.engine === "nmap"
        ? (input.nmapProfile ?? "quick")
        : input.engine === "bbot"
          ? (input.bbotPreset ?? "subdomain-enum")
          : undefined,
    state: "running",
    startedAt: Date.now(),
    events: 0,
    log: [],
    format: input.engine === "nmap" ? "nmap" : "bbot",
    origin: opts.origin,
    watchId: opts.watchId,
    watchName: opts.watchName,
    via: viaDistro,
    chunks: [],
    size: 0,
    onEnd: opts.onEnd,
  };
  store.jobs.set(id, job);
  logLine(
    job,
    `Starting ${ENGINE_NAME[input.engine]} on ${loc.label}${
      viaDistro ? ` (via ${viaDistro}, WSL)` : ""
    } against ${targets.map((t) => t.value).join(", ")}`,
  );
  if (opts.by === "ai") logLine(job, "Started by an AI tool, through Lattice's AI connection.");
  if (input.engine !== "builtin") logLine(job, `Command: ${p.display}`);
  if (p.scopeRule) logLine(job, `Inside the scope file: ${p.scopeRule}`);
  // The run log has the scan before it starts, so one cut off by a crash is still there.
  job.logged = true;
  void logStart({
    id,
    startedAt: job.startedAt,
    by: opts.origin === "watch" ? "watch" : (opts.by ?? "you"),
    watch: opts.origin === "watch" ? opts.watchName : undefined,
    engine: input.engine,
    command: p.display,
    location: viaDistro ? `${loc.label} (via ${viaDistro}, WSL)` : loc.label,
    from: p.networks,
    target: job.target,
    result: "running",
  });

  // Route a This-PC Linux tool through its WSL distro; everything else runs where it is.
  const launchLoc = viaDistro ? { ...loc, kind: "wsl" as const, name: viaDistro } : loc;
  let proc: Proc;
  try {
    await opts.beforeSpawn?.({
      location: launchLoc.kind === "wsl" ? `wsl:${launchLoc.name}` : launchLoc.id,
      marker,
    });
    proc = launchAt(launchLoc, cmd, args, {
      sshUser: input.sshUser,
      stdin,
      marker,
      limitSec: Math.ceil(timeLimit / 1000) + LOCATION_GRACE_SEC,
    });
  } catch (err) {
    finish(job, "failed", err instanceof Error ? err.message : String(err));
    return view(job, true);
  }

  let stopping = false;
  job.stop = () => {
    stopping = true;
    return proc.kill().catch(() => undefined);
  };
  let pidKnown = false;
  let xmlStarted = false;
  const notePid = (pid: string | null) => {
    if (pidKnown || !pid) return;
    pidKnown = true;
    try {
      opts.onPid?.(pid);
    } catch {
      /* the caller's record-keeping must not stop the scan */
    }
  };
  notePid(proc.pid());
  job.timer = setTimeout(() => {
    logLine(job, "Time limit reached; stopping.");
    job.endReason ??= "timeout";
    job.stop?.();
  }, timeLimit);

  // A scan that must send from an interface (a VPN) is stopped if it goes away, so it never
  // carries on over the ordinary connection.
  if (input.iface) {
    let misses = 0;
    const watcher = setInterval(() => {
      if (job.state !== "running") {
        clearInterval(watcher);
        return;
      }
      void locationDetail(sendsFrom.id, sendsFrom.sshUser, true)
        .then((now) => {
          // A check that couldn't be made says nothing about the interface.
          if (!now.ok || job.state !== "running") return;
          misses = now.networks.some((n) => n.name === input.iface) ? 0 : misses + 1;
          if (misses < IFACE_MISSES) return;
          clearInterval(watcher);
          job.error = `The network interface ${input.iface} went down during the scan, so it was stopped.`;
          logLine(job, job.error);
          job.endReason ??= "interface-down";
          void job.stop?.();
        })
        .catch(() => undefined);
    }, IFACE_CHECK_MS);
    watcher.unref?.();
  }

  proc.child.stdout?.on(
    "data",
    lines((line) => {
      if (!pidKnown && proc.takePidLine(line)) {
        notePid(proc.pid());
        return;
      }
      if (input.engine === "nmap") {
        // A login shell on a WSL distro or VM may print something (an ssh-agent line, a
        // banner) before nmap starts: that goes to the log, not in front of the XML.
        if (!xmlStarted) {
          if (!line.trimStart().startsWith("<")) {
            if (line.trim()) logLine(job, line.trim());
            return;
          }
          xmlStarted = true;
        }
        append(job, `${line}\n`);
        const pct = line.match(/<taskprogress[^>]*percent="([\d.]+)"/);
        if (pct) job.progress = Math.min(1, Number(pct[1]) / 100);
        const task = line.match(/<taskbegin task="([^"]+)"/);
        if (task) logLine(job, task[1]);
        if (/^<host[\s>]/.test(line)) job.events += 1;
        return;
      }
      const t = line.trim();
      if (input.engine === "builtin" && t.startsWith("@")) {
        // The agent's side channel: progress, log lines and errors.
        if (t.startsWith("@progress ")) job.progress = Math.min(1, Number(t.slice(10)) || 0);
        else if (t.startsWith("@log ")) logLine(job, t.slice(5));
        else if (t.startsWith("@error ")) {
          job.error = t.slice(7);
          logLine(job, t.slice(7));
        }
        return;
      }
      if (t.startsWith("{")) {
        job.events += 1;
        // HTTP responses and the like are never drawn and are most of a web scan's bytes:
        // only the address, title and status code of each are kept. BBOT's SCAN lines are
        // kept whole: the last one says whether the scan finished.
        let kept: string | null = t;
        if (input.engine === "bbot" && !/^\{\s*"type"\s*:\s*"SCAN"/.test(t)) kept = bbotKeepLine(t);
        if (kept === null) return;
        append(job, `${kept}\n`);
        if (input.engine === "bbot") {
          const type = t.match(/"type":\s*"([A-Z_]+)"/)?.[1];
          const data = t.match(/"data":\s*"([^"]{1,120})"/)?.[1];
          if (type && type !== "SCAN" && data) logLine(job, `${type} ${data}`);
        }
      } else logLine(job, t);
    }),
  );
  proc.child.stderr?.on(
    "data",
    lines((line) => logLine(job, line)),
  );
  proc.child.on("error", (err) =>
    finish(
      job,
      "failed",
      `Could not start ${ENGINE_NAME[input.engine]} on ${loc.label}: ${err.message}`,
    ),
  );
  proc.child.on("close", (code) => {
    job.exitCode = code;
    // nmap sending from an interface dies on its own when it goes away, before the watcher
    // above sees it: look once more, so the run says why it ended instead of just failing.
    if (input.iface && !stopping && code !== 0) {
      void ifaceGone(sendsFrom, input.iface)
        .then((gone) => {
          if (!gone) return;
          job.error = `The network interface ${input.iface} went down during the scan, so it was stopped.`;
          logLine(job, job.error);
          job.endReason ??= "interface-down";
        })
        .finally(() => closed(code));
    } else closed(code);
  });

  function closed(code: number | null) {
    if (stopping) {
      job.endReason ??= "stopped";
      finish(job, "stopped");
    } else if (code === 0) finish(job, "done");
    else if (job.size) {
      // Something came back, but not a clean run: draw it, and don't treat it as complete.
      job.partial = true;
      finish(job, "done");
      logLine(job, `${ENGINE_NAME[input.engine]} exited with code ${code}; showing what it found.`);
    } else {
      finish(
        job,
        "failed",
        job.error ??
          `${ENGINE_NAME[input.engine]} exited with code ${code}. ${job.log.at(-1) ?? ""}`.trim(),
      );
    }
  }

  return view(job, false);
}

/** True only when a check of the location worked and the interface is not among its networks. */
async function ifaceGone(at: { id: string; sshUser?: string }, iface: string): Promise<boolean> {
  try {
    const now = await locationDetail(at.id, at.sshUser, true);
    return now.ok && !now.networks.some((n) => n.name === iface);
  } catch {
    return false;
  }
}

/**
 * Stop every running scan, for Lattice shutting down: each ends as `reason`. Resolves once
 * they have all ended, or after `waitMs`.
 */
export async function stopAll(reason: EndReason, waitMs = 15_000): Promise<void> {
  const running = [...store.jobs.values()].filter((j) => j.state === "running");
  if (!running.length) return;
  const closed = Promise.all(
    running.map(
      (j) =>
        new Promise<void>((done) => {
          const before = j.onEnd;
          j.onEnd = (end) => {
            before?.(end);
            done();
          };
          j.endReason ??= reason;
          logLine(j, "Lattice is shutting down; stopping this scan.");
          void (j.stop?.() ?? Promise.resolve());
        }),
    ),
  );
  await Promise.race([closed, new Promise((done) => setTimeout(done, waitMs).unref())]);
}

/** The run log: every scan Lattice has started, newest first. */
export async function runHistory(): Promise<RunLogEntry[]> {
  const running = new Set(
    [...store.jobs.values()].filter((j) => j.state === "running").map((j) => j.id),
  );
  return readRunLog(running);
}

/** A scan the page started. Watch runs are not the page's to read or stop. */
function pageJob(id: string): Job | undefined {
  const job = store.jobs.get(id);
  return job && job.origin !== "watch" ? job : undefined;
}

export function jobStatus(id: string, withOutput: boolean, since?: number): JobView | null {
  const job = pageJob(id);
  return job ? view(job, withOutput, since) : null;
}

/** Drop a watch run's job once its output is safely on disk. */
export function releaseJob(id: string): void {
  const job = store.jobs.get(id);
  if (job && job.origin === "watch" && job.state !== "running") store.jobs.delete(id);
}

export function stopJob(id: string): JobView | null {
  const job = pageJob(id);
  if (!job) return null;
  if (job.state === "running") {
    logLine(job, "Stopping…");
    job.stop?.();
  }
  return view(job, false);
}

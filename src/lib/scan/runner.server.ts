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
  type Proc,
} from "@/lib/scan/locations.server";
import { bbotLineDrawn } from "@/lib/graph/bbot";
import { randomBytes } from "node:crypto";
import { MIN_PREFIX, parseTarget, type Target } from "@/lib/scan/target";
import { launchSchema, type LaunchInput } from "@/lib/scan/schema";
import { checkScope } from "@/lib/scan/scopefile";
import { loadScope } from "@/lib/scan/scopefile.server";
import { MONITOR_OFF, monitorOff, SCAN_OFF, scanOff } from "@/lib/scan/switches";
import { z } from "zod";
import {
  BBOT_PRESETS,
  NMAP_PROFILES,
  type Engine,
  type JobView,
  type LocationDetail,
  type RunnerInfo,
  type SshKeyInfo,
  type StartInput,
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
  const { chunks, size, stop, timer, ...rest } = job;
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
  /**
   * Called and awaited just before the scanner starts, with where it will really run (a This
   * PC tool runs in a WSL distro): a watch writes this down first, so a scanner orphaned by a
   * crash can be found and stopped later.
   */
  beforeSpawn?: (where: { location: string; marker: string }) => Promise<void>;
  /** Called once the scanner's process id at its location is known. */
  onPid?: (pid: string) => void;
};

/** Extra time the location's own limit allows past Lattice's, so Lattice's stop comes first. */
const LOCATION_GRACE_SEC = 60;

function zodMessage(e: unknown): string {
  if (e instanceof z.ZodError) {
    const first = e.issues[0];
    return `The scan settings are not valid (${first?.path.join(".") || "input"}: ${first?.message ?? "invalid"}).`;
  }
  return e instanceof Error ? e.message : String(e);
}

/** The request from the Run panel. Who may call it was checked in src/start.ts. */
export async function startJob(input: StartInput): Promise<JobView> {
  if (!input.authorized)
    throw new Error("Confirm that you own this target or have permission to scan it.");
  return launch(
    {
      location: input.location,
      sshUser: input.sshUser,
      engine: input.engine,
      targets: [input.target],
      nmapProfile: input.nmapProfile,
      bbotPreset: input.bbotPreset,
    },
    { origin: "hand" },
  );
}

/**
 * Start a scan. Everything a request is checked for is checked again here, whoever asks: a
 * watch's settings come from a file on disk and get no lighter treatment than the page.
 */
export async function launch(raw: LaunchInput, opts: LaunchOpts): Promise<JobView> {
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
  // Only nmap takes an exclusion list, and only addresses and ranges.
  const exclusions: string[] = [];
  for (const text of input.exclude ?? []) {
    if (input.engine !== "nmap") throw new Error("Only nmap takes an exclusion list.");
    const parsed = parseTarget(text);
    if (!parsed.ok || parsed.target.kind === "host")
      throw new Error(`${text.slice(0, 80)}: leave out an address or a range.`);
    if (!exclusions.includes(parsed.target.value)) exclusions.push(parsed.target.value);
  }

  // A watch on a public target must be wholly inside the scope file, checked at every run.
  const blacklist = new Set(input.blacklist ?? []);
  if (opts.origin === "watch") {
    const scope = await loadScope();
    for (const target of targets) {
      const verdict = checkScope(target, input.engine, scope);
      if (!verdict.ok) throw new Error(verdict.reason);
      for (const name of verdict.blacklist ?? []) blacklist.add(name);
    }
  }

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
    if (!tool.available)
      throw new Error(
        tool.missing ?? `${ENGINE_NAME[input.engine]} isn't available on ${loc.label}.`,
      );
    viaDistro = loc.kind === "local" ? tool.via : undefined;
  }
  if (viaDistro) sendsFrom = { id: `wsl:${viaDistro}`, label: viaDistro };
  // A required network interface must be there, with an address, when the run starts.
  if (input.iface) {
    const now = await locationDetail(sendsFrom.id, sendsFrom.sshUser, true);
    if (!now.ok) throw new Error(now.reason);
    if (!now.networks.some((n) => n.name === input.iface))
      throw new InterfaceDownError(
        `The network interface ${input.iface} isn't up on ${sendsFrom.label}, so the scan did not start.`,
      );
  }

  // What to run, as an argv array; nothing goes through a shell string on this side.
  let cmd: string;
  let args: string[];
  let stdin: string | undefined;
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
    };
    args = ["--input-type=module", "-", JSON.stringify(agentInput)];
    stdin = agentSource;
  } else if (input.engine === "nmap") {
    const profile = NMAP_PROFILES[input.nmapProfile ?? "quick"] ?? NMAP_PROFILES.quick;
    cmd = "nmap";
    args = [...profile.args, "--stats-every", "3s", "-oX", "-"];
    if (targets.every((t) => t.kind !== "cidr")) args.push("-Pn");
    if (input.iface) args.push("-e", input.iface);
    if (exclusions.length) args.push("--exclude", exclusions.join(","));
    // "--" ends nmap's options: nothing after it is read as a flag.
    args.push("--", ...targets.map((t) => t.value));
  } else {
    const preset =
      BBOT_PRESETS[input.bbotPreset ?? "subdomain-enum"] ?? BBOT_PRESETS["subdomain-enum"];
    cmd = "bbot";
    args = [
      "-t",
      ...targets.map((t) => t.value),
      "-p",
      ...preset.presets,
      "-y",
      "--json",
      "-n",
      `lattice_${Date.now().toString(36)}`,
    ];
    if (blacklist.size) args.push("-b", ...blacklist);
  }
  if (loc.kind === "local" && input.engine !== "builtin" && !viaDistro) {
    // Local tools may live outside PATH (pipx, Homebrew); use the path detection found.
    cmd = (await findLocalTool(cmd)) ?? cmd;
  }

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
        // HTTP responses and the like are never drawn and are most of a web scan's bytes.
        // BBOT's SCAN lines are kept: the last one says whether the scan finished.
        if (input.engine === "bbot" && !bbotLineDrawn(t) && !/^\{\s*"type"\s*:\s*"SCAN"/.test(t))
          return;
        append(job, `${t}\n`);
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

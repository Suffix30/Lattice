/**
 * Local scan runner. A scan starts only when the request comes from a browser on the
 * computer running Lattice, at a localhost address, from Lattice's own page.
 * Scans run at a location: this computer, a WSL distro, or a VirtualBox VM over SSH.
 */
import { getRequestHeader, getRequestIP } from "@tanstack/react-start/server";
import agentSource from "../../../scripts/lattice-agent.mjs?raw";
import {
  HOST_OS,
  findLocalTool,
  findLocation,
  launchAt,
  listLocations,
  locationDetail,
  sshKeyInfo,
  startLocation,
  type Proc,
} from "@/lib/scan/locations.server";
import { bbotLineDrawn } from "@/lib/graph/bbot";
import { MIN_PREFIX, parseTarget } from "@/lib/scan/target";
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

type Job = JobView & {
  chunks: string[];
  size: number;
  stop?: () => void;
  timer?: ReturnType<typeof setTimeout>;
};

type Store = { jobs: Map<string, Job> };

// Survives dev-server hot reloads.
const store: Store = ((globalThis as { __latticeScan?: Store }).__latticeScan ??= {
  jobs: new Map(),
});

// ---------------------------------------------------------------- guard

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostnameOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value.includes("://") ? value : `http://${value}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Why scanning is off for this request, or null when it may run. */
export function blockedReason(): string | null {
  if (process.env.LATTICE_SCAN === "off") return "Scanning was turned off with LATTICE_SCAN=off.";
  return requestBlockedReason();
}

/** Why this request is refused whatever it asks for: it must come from this computer, from Lattice. */
export function requestBlockedReason(): string | null {
  const ip = (getRequestIP() ?? "").replace(/^::ffff:/, "");
  if (ip !== "127.0.0.1" && ip !== "::1") {
    return "Scans can only be started from the computer that is running Lattice.";
  }
  // Host and Origin checks stop other websites and DNS rebinding from driving the runner.
  const host = hostnameOf(getRequestHeader("host"));
  if (!host || !LOOPBACK_HOSTS.has(host)) {
    return "Open Lattice through localhost (for example http://localhost:8080) to scan.";
  }
  const origin = getRequestHeader("origin");
  if (origin && !LOOPBACK_HOSTS.has(hostnameOf(origin) ?? ""))
    return "Scan requests must come from Lattice itself.";
  const site = getRequestHeader("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none")
    return "Scan requests must come from Lattice itself.";
  return null;
}

function guard() {
  const reason = blockedReason();
  if (reason) throw new Error(reason);
}

// ---------------------------------------------------------------- locations

export async function runnerInfo(force = false): Promise<RunnerInfo> {
  const reason = blockedReason();
  if (reason) return { enabled: false, reason };
  prune();
  return {
    enabled: true,
    os: HOST_OS,
    locations: await listLocations(force),
    jobs: [...store.jobs.values()].map((j) => view(j, false)),
  };
}

export async function detailFor(
  id: string,
  sshUser: string | undefined,
  force: boolean,
): Promise<LocationDetail> {
  guard();
  return locationDetail(id, sshUser, force);
}

export async function startLocationNow(id: string): Promise<void> {
  guard();
  await startLocation(id);
}

export async function sshKey(create: boolean): Promise<SshKeyInfo> {
  guard();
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

export async function startJob(input: StartInput): Promise<JobView> {
  guard();
  prune();
  if (!input.authorized)
    throw new Error("Confirm that you own this target or have permission to scan it.");

  const loc = await findLocation(input.location);
  if ([...store.jobs.values()].some((j) => j.state === "running" && j.location === loc.id)) {
    throw new Error(
      `A scan is already running on ${loc.label}. Stop it, or pick another location.`,
    );
  }

  const parsed = parseTarget(input.target);
  if (!parsed.ok) throw new Error(parsed.error);
  const target = parsed.target;
  if (target.kind === "cidr" && target.prefix < MIN_PREFIX[input.engine]) {
    throw new Error(
      `That range is too wide for this engine. Use /${MIN_PREFIX[input.engine]} or smaller.`,
    );
  }

  const detail = await locationDetail(loc.id, input.sshUser, false);
  if (!detail.ok) throw new Error(detail.reason);
  const tool = detail.tools[input.engine];
  if (!tool.available)
    throw new Error(
      tool.missing ?? `${ENGINE_NAME[input.engine]} isn't available on ${loc.label}.`,
    );
  // "This PC" with a Linux-only tool runs it through the WSL distro that has it.
  const viaDistro = loc.kind === "local" ? tool.via : undefined;

  // What to run, as an argv array; nothing goes through a shell string on this side.
  let cmd: string;
  let args: string[];
  let stdin: string | undefined;
  if (input.engine === "builtin") {
    cmd = loc.kind === "local" ? process.execPath : "node";
    args = ["--input-type=module", "-", JSON.stringify({ target })];
    stdin = agentSource;
  } else if (input.engine === "nmap") {
    const profile = NMAP_PROFILES[input.nmapProfile ?? "quick"] ?? NMAP_PROFILES.quick;
    cmd = "nmap";
    args = [...profile.args, "--stats-every", "3s", "-oX", "-"];
    if (target.kind !== "cidr") args.push("-Pn");
    args.push(target.value);
  } else {
    const preset =
      BBOT_PRESETS[input.bbotPreset ?? "subdomain-enum"] ?? BBOT_PRESETS["subdomain-enum"];
    cmd = "bbot";
    args = [
      "-t",
      target.value,
      "-p",
      ...preset.presets,
      "-y",
      "--json",
      "-n",
      `lattice_${Date.now().toString(36)}`,
    ];
  }
  if (loc.kind === "local" && input.engine !== "builtin" && !viaDistro) {
    // Local tools may live outside PATH (pipx, Homebrew); use the path detection found.
    cmd = (await findLocalTool(cmd)) ?? cmd;
  }

  const id = `scan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const job: Job = {
    id,
    location: loc.id,
    locationLabel: loc.label,
    engine: input.engine,
    target: target.value,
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
    chunks: [],
    size: 0,
  };
  store.jobs.set(id, job);
  logLine(
    job,
    `Starting ${ENGINE_NAME[input.engine]} on ${loc.label}${
      viaDistro ? ` (via ${viaDistro}, WSL)` : ""
    } against ${target.value}`,
  );

  // Route a This-PC Linux tool through its WSL distro; everything else runs where it is.
  const launchLoc = viaDistro ? { ...loc, kind: "wsl" as const, name: viaDistro } : loc;
  let proc: Proc;
  try {
    proc = launchAt(launchLoc, cmd, args, { sshUser: input.sshUser, stdin });
  } catch (err) {
    finish(job, "failed", err instanceof Error ? err.message : String(err));
    return view(job, true);
  }

  let stopping = false;
  job.stop = () => {
    stopping = true;
    proc.kill();
  };
  job.timer = setTimeout(() => {
    logLine(job, "Time limit reached; stopping.");
    job.stop?.();
  }, TIMEOUT[input.engine]);

  let awaitingPid = proc.pidFirst;
  proc.child.stdout?.on(
    "data",
    lines((line) => {
      if (awaitingPid) {
        awaitingPid = false;
        if (/^\d+$/.test(line.trim())) {
          proc.setPid(line.trim());
          return;
        }
      }
      if (input.engine === "nmap") {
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
        if (input.engine === "bbot" && !bbotLineDrawn(t)) return;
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
    if (stopping) finish(job, "stopped");
    else if (code === 0) finish(job, "done");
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
  });

  return view(job, false);
}

export function jobStatus(id: string, withOutput: boolean, since?: number): JobView | null {
  guard();
  const job = store.jobs.get(id);
  return job ? view(job, withOutput, since) : null;
}

export function stopJob(id: string): JobView | null {
  guard();
  const job = store.jobs.get(id);
  if (!job) return null;
  if (job.state === "running") {
    logLine(job, "Stopping…");
    job.stop?.();
  }
  return view(job, false);
}

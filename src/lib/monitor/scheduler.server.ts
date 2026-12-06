/**
 * Scan watches: scans Lattice starts on its own, on a timer, with no page open.
 *
 * Every tick, each scan watch whose time has come is started, one scan per location: a watch
 * whose location is busy (a scan by hand, or another watch) waits its turn. The next run is
 * timed from the end of the last one, plus a little jitter, so a computer that slept for a
 * week runs each watch once on waking, not once per missed interval.
 *
 * Everything a scan needs is checked again by the runner's `launch` at every run: the
 * settings come from a file on disk and get no lighter treatment than a request.
 */
import { dict, own } from "@/lib/dict";
import { driftReason, hostNames, type Resolved } from "@/lib/monitor/drift";
import {
  appendLine,
  idsWith,
  newId,
  pathFor,
  readJson,
  writeJson,
  logEvent,
  outputPath,
  pruneOutputs,
  rotateIfLarge,
  writeText,
} from "@/lib/monitor/disk.server";
import { MIN_EVERY, type ScanWatch } from "@/lib/monitor/config";
import { nextShipScan } from "@/lib/monitor/rhythm";
import { watchRhythm } from "@/lib/monitor/rhythm.server";
import { InterfaceDownError, type JobEnd, type LaunchOpts } from "@/lib/scan/runner.server";
import { quietEnd } from "@/lib/monitor/quiet";
import type { LaunchInput } from "@/lib/scan/schema";
import { monitorOff, scanOff } from "@/lib/scan/switches";
import type { JobView } from "@/lib/scan/types";

export type Outcome =
  | "complete"
  | "empty"
  | "timed-out"
  | "interrupted"
  | "preempted"
  | "failed"
  /** Not started: something changed since the watch was accepted (a name now resolves elsewhere). */
  | "skipped";

export type LastRun = {
  runId: string;
  outcome: Outcome;
  startedAt: number;
  endedAt: number;
  reason?: string;
  hosts?: number;
  ports?: number;
  /** The run's output file in the data folder, if it had output. */
  output?: string;
};

/** A run that has started and not yet been recorded as ended. Written before the launch. */
export type RunningRecord = {
  runId: string;
  /** A random tag the scanner runs under at its location, so it can be found and stopped. */
  marker: string;
  location: string;
  sshUser?: string;
  /** Where the scanner really runs (a This PC tool runs in a WSL distro), once known. */
  launchLocation?: string;
  /** The scanner's process id there, once known. */
  pid?: string;
  startedAt: number;
  jobId?: string;
};

/** A scanner that may have outlived its run (Lattice stopped mid-scan), to be stopped. */
export type Stray = { marker: string; location: string; sshUser?: string; pid?: string };

/** What the scheduler keeps per scan watch, apart from its inventory. */
export type ScanState = {
  v: 1;
  nextDue?: number;
  /** Failed runs in a row. */
  failStreak: number;
  last?: LastRun;
  running?: RunningRecord;
  /** For This PC on Windows: the WSL distro its tool last ran through, to start next time. */
  via?: string;
  /** Scanners to make sure are stopped. */
  strays?: Stray[];
  /** What the watch's hostnames resolved to when it was accepted (its first run). */
  resolved?: Resolved;
};

export type Deps = {
  launch: (input: LaunchInput, opts: LaunchOpts) => Promise<JobView>;
  runningAt: (location: string) => JobView | undefined;
  /** Drop a finished watch job from the runner's memory. */
  release: (jobId: string) => void;
  /** Stop a scanner left running by an earlier Lattice. Resolves to how many were stopped. */
  stopStray: (stray: Stray) => Promise<number>;
  /** Tell the owner something about the watch through the webhook. */
  alert: (w: ScanWatch, text: string) => Promise<void>;
  /**
   * Get the watch's location ready: start a stopped WSL distro (and the distro a This PC tool
   * runs through), or a stopped VM when the watch allows it. Returns that distro, if any.
   */
  prepare: (w: ScanWatch, via: string | undefined) => Promise<{ via?: string }>;
  /** The addresses a hostname resolves to now. */
  resolve: (name: string) => Promise<string[]>;
  now: () => number;
  random: () => number;
  /** Decide whether an ended run is complete, and keep what it found. */
  settle: (
    w: ScanWatch,
    runId: string,
    end: JobEnd,
  ) => Promise<{
    complete: boolean;
    empty?: boolean;
    hosts?: number;
    ports?: number;
    reason?: string;
  }>;
};

type Live = {
  states: Map<string, ScanState>;
  /** Runs whose end is still being written down. */
  pending: Set<Promise<void>>;
  /** Watch id → job id, while its scan runs. */
  active: Map<string, string>;
  /** Watches that are due but whose location is busy. */
  queued: Set<string>;
  /** Locations a launch is being prepared for in this tick. */
  launching: Set<string>;
};

const g = globalThis as { __latticeScheduler?: Live };
const live = (): Live =>
  (g.__latticeScheduler ??= {
    states: new Map(),
    pending: new Set(),
    active: new Map(),
    queued: new Set(),
    launching: new Set(),
  });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const JITTER_MAX = 10 * 60_000;
/** Run outputs kept per watch, newest first; older ones are deleted. */
const KEEP_OUTPUTS = 30;

export async function loadState(id: string): Promise<ScanState> {
  const l = live();
  const cached = l.states.get(id);
  if (cached) return cached;
  const read = await readJson<ScanState>(pathFor("scanstate", id));
  let state: ScanState;
  if (read.state === "ok" && read.value && read.value.v === 1) state = read.value;
  else if (read.state === "missing") state = { v: 1, failStreak: 0 };
  else throw new Error("This watch's schedule can't be read. Lattice left it alone.");
  if (typeof state.failStreak !== "number") state.failStreak = 0;
  l.states.set(id, state);
  return state;
}

export async function saveState(id: string, state: ScanState): Promise<void> {
  await writeJson(pathFor("scanstate", id), state);
}

const DAY = 24 * 60 * 60_000;
/** Failed runs in a row that double the interval, and send one alert. */
const BACKOFF_AFTER = 3;

/**
 * How long until the next run after this one. Every three failures in a row double the
 * interval, up to a day (never shorter than the watch's own interval).
 */
export function intervalFor(w: ScanWatch, state: ScanState): number {
  const steps = Math.floor(state.failStreak / BACKOFF_AFTER);
  if (!steps) return w.everyMs;
  return Math.max(w.everyMs, Math.min(w.everyMs * 2 ** steps, DAY));
}

export function nextAfter(w: ScanWatch, state: ScanState, endedAt: number, random: number): number {
  const interval = intervalFor(w, state);
  return endedAt + interval + Math.floor(random * Math.min(interval * 0.1, JITTER_MAX));
}

/**
 * With `rhythm` on and a rhythm known, the next run comes just after the target usually
 * changes, when that is sooner than the interval would have it, and never sooner than the
 * engine's shortest interval. A watch that is failing keeps its backed-off interval.
 */
async function withRhythm(
  w: ScanWatch,
  state: ScanState,
  endedAt: number,
  next: number,
): Promise<number> {
  if (!w.rhythm || state.failStreak >= BACKOFF_AFTER) return next;
  try {
    const at = nextShipScan(await watchRhythm(w.id), endedAt + MIN_EVERY[w.engine]);
    return at != null && at < next ? at : next;
  } catch {
    return next;
  }
}

function inputFor(w: ScanWatch, via: string | undefined): LaunchInput {
  return {
    via,
    location: w.location,
    sshUser: w.sshUser,
    engine: w.engine,
    targets: w.targets,
    nmapProfile: w.engine === "nmap" ? (w.profile as LaunchInput["nmapProfile"]) : undefined,
    bbotPreset: w.engine === "bbot" ? (w.profile as LaunchInput["bbotPreset"]) : undefined,
    blacklist: w.blacklist.length ? w.blacklist : undefined,
    timeLimitMs: w.timeLimitMs,
    iface: w.iface,
    exclude: w.exclude.length ? w.exclude : undefined,
    program: w.program,
  };
}

/** A watch's run log is kept to about this many bytes, and one older copy. */
const ATTEMPTS_MAX = 512 * 1024;

async function record(w: ScanWatch, entry: Record<string, unknown>): Promise<void> {
  await rotateIfLarge(pathFor("attempts", w.id), ATTEMPTS_MAX).catch(() => undefined);
  await appendLine(pathFor("attempts", w.id), { at: Date.now(), ...entry }).catch((e) =>
    logEvent({ watch: w.name, event: "attempts-failed", message: message(e) }),
  );
}

/** Record how a run ended and when the next one is due. */
async function conclude(
  w: ScanWatch,
  state: ScanState,
  last: LastRun,
  deps: Pick<Deps, "now" | "random" | "alert">,
): Promise<void> {
  // A run cut short by Lattice stopping may have left its scanner behind: make sure it stops.
  if (last.outcome === "interrupted" && state.running?.launchLocation) {
    const r = state.running;
    (state.strays ??= []).push({
      marker: r.marker,
      location: r.launchLocation!,
      sshUser: r.sshUser,
      pid: r.pid,
    });
  }
  const before = state.last;
  state.last = last;
  state.running = undefined;
  // A skipped run is news once, not every interval.
  if (
    last.outcome === "skipped" &&
    !(before?.outcome === "skipped" && before.reason === last.reason)
  ) {
    await deps
      .alert(w, `${w.name} skipped a run: ${last.reason ?? "no reason given"}`)
      .catch((e) => logEvent({ watch: w.name, event: "alert-failed", message: message(e) }));
  }
  if (last.outcome === "failed") state.failStreak += 1;
  else if (last.outcome === "complete" || last.outcome === "empty") state.failStreak = 0;
  // One alert when a watch starts failing, not one per failure.
  if (last.outcome === "failed" && state.failStreak === BACKOFF_AFTER) {
    const every = Math.round(intervalFor(w, state) / 60_000);
    await deps
      .alert(
        w,
        `${w.name} failed ${BACKOFF_AFTER} runs in a row (${last.reason ?? "no reason given"}). ` +
          `It now runs every ${every >= 120 ? `${Math.round(every / 60)} hours` : `${every} minutes`} until a run succeeds.`,
      )
      .catch((e) => logEvent({ watch: w.name, event: "alert-failed", message: message(e) }));
  }
  // A run that did not get to finish through no fault of its own goes again as soon as it can.
  state.nextDue =
    last.outcome === "preempted" || last.outcome === "interrupted"
      ? deps.now()
      : await withRhythm(w, state, last.endedAt, nextAfter(w, state, last.endedAt, deps.random()));
  await saveState(w.id, state).catch((e) =>
    logEvent({ watch: w.name, event: "save-failed", message: message(e) }),
  );
  await record(w, { event: "end", ...last });
}

function outcomeOf(end: JobEnd): Outcome | null {
  if (end.reason === "preempted") return "preempted";
  if (end.reason === "interrupted" || end.reason === "stopped" || end.reason === "interface-down")
    return "interrupted";
  if (end.reason === "timeout") return "timed-out";
  if (end.state !== "done" || end.partial || end.exitCode !== 0) return "failed";
  return null;
}

async function ended(w: ScanWatch, runId: string, end: JobEnd, deps: Deps): Promise<void> {
  const l = live();
  l.active.delete(w.id);
  const state = await loadState(w.id);
  // The output goes to disk first; then the runner lets go of it.
  let output: string | undefined;
  if (end.output) {
    const file = outputPath(w.id, runId, w.engine === "nmap" ? "xml" : "ndjson");
    try {
      await writeText(file, end.output);
      output = `${runId}.${w.engine === "nmap" ? "xml" : "ndjson"}`;
      await pruneOutputs(w.id, KEEP_OUTPUTS);
    } catch (e) {
      await logEvent({ watch: w.name, event: "output-failed", message: message(e) });
    }
  }
  deps.release(end.id);
  if (end.via && !w.via) state.via = end.via;
  let outcome = outcomeOf(end);
  let found: Awaited<ReturnType<Deps["settle"]>> = { complete: false };
  if (!outcome) {
    try {
      found = await deps.settle(w, runId, end);
      outcome = found.complete ? (found.empty ? "empty" : "complete") : "failed";
    } catch (e) {
      found = { complete: false, reason: message(e) };
      outcome = "failed";
    }
  }
  await conclude(
    w,
    state,
    {
      runId,
      outcome,
      startedAt: end.startedAt,
      endedAt: end.endedAt,
      reason:
        found.reason ??
        (outcome === "failed"
          ? end.error
          : outcome === "timed-out"
            ? "Time limit reached."
            : end.reason === "interface-down"
              ? end.error
              : undefined),
      hosts: found.hosts,
      ports: found.ports,
      output,
    },
    deps,
  );
}

/**
 * Whether a hostname the watch scans now resolves to an address it did not resolve to when
 * the watch was accepted. The first run records what they resolve to; a name that cannot be
 * resolved then is not accepted. Returns the reason to skip, or null to go ahead.
 */
async function drifted(w: ScanWatch, state: ScanState, deps: Deps): Promise<string | null> {
  const names = hostNames(w.targets);
  if (!names.length) return null;
  // Names are hostnames, and `constructor` is a valid one.
  const now = dict<string[]>();
  for (const name of names) {
    try {
      now[name] = [...new Set(await deps.resolve(name))].sort();
    } catch (e) {
      return `${name} could not be resolved (${message(e)}).`;
    }
  }
  if (!state.resolved) {
    const empty = names.find((n) => !now[n].length);
    if (empty) return `${empty} does not resolve to any address.`;
    state.resolved = { at: deps.now(), names: now };
    await saveState(w.id, state);
    await record(w, { event: "accepted", resolved: now });
    return null;
  }
  for (const name of names) {
    const reason = driftReason(name, own(state.resolved.names, name) ?? [], now[name]);
    if (reason) return `${reason} Lattice did not scan it. ${ACCEPT_HINT(w)}`;
  }
  return null;
}

const ACCEPT_HINT = (w: ScanWatch) =>
  `If the change is expected, remove "resolved" from scanstate/${w.id}.json in Lattice's data folder to accept it.`;

async function start(w: ScanWatch, state: ScanState, deps: Deps): Promise<void> {
  const l = live();
  const runId = newId();
  const now = deps.now();
  const skip = await drifted(w, state, deps).catch(
    (e) => `The check before the run failed: ${message(e)}`,
  );
  if (skip) {
    await logEvent({ watch: w.name, event: "skipped", reason: skip });
    await conclude(
      w,
      state,
      { runId, outcome: "skipped", startedAt: now, endedAt: now, reason: skip },
      deps,
    );
    return;
  }
  const marker = newId();
  state.running = { runId, marker, location: w.location, sshUser: w.sshUser, startedAt: now };
  await saveState(w.id, state);
  await record(w, { event: "launch", runId, location: w.location, marker });
  const mine = () => (state.running?.runId === runId ? state.running : undefined);
  try {
    const ready = await deps.prepare(w, w.via ?? state.via);
    const job = await deps.launch(inputFor(w, ready.via), {
      origin: "watch",
      watchId: w.id,
      watchName: w.name,
      marker,
      // Where the scanner will run is on disk before it starts.
      beforeSpawn: async ({ location }) => {
        const r = mine();
        if (!r) return;
        r.launchLocation = location;
        await saveState(w.id, state);
        await record(w, { event: "spawn", runId, location, marker });
      },
      onPid: (pid) => {
        const r = mine();
        if (!r) return;
        r.pid = pid;
        // Tracked like a run's end, so shutting down waits for the pid to be on disk: it is
        // how the next start finds and stops a scanner left running.
        const done = Promise.all([
          saveState(w.id, state).catch(() => undefined),
          record(w, { event: "pid", runId, pid }),
        ]).then(() => undefined);
        l.pending.add(done);
        void done.finally(() => l.pending.delete(done));
      },
      onEnd: (end) => {
        const done = ended(w, runId, end, deps);
        l.pending.add(done);
        void done.finally(() => l.pending.delete(done));
      },
    });
    if (state.running?.runId === runId) {
      state.running.jobId = job.id;
      if (job.state === "running") l.active.set(w.id, job.id);
      await saveState(w.id, state).catch(() => undefined);
    }
  } catch (e) {
    // A required interface that isn't there is not a failure to back off from: the watch
    // waits for it, and says so once.
    const outcome = e instanceof InterfaceDownError ? "skipped" : "failed";
    await conclude(
      w,
      state,
      { runId, outcome, startedAt: now, endedAt: deps.now(), reason: message(e) },
      deps,
    );
  }
}

/**
 * Deal with what an earlier Lattice left: a run still marked as going (Lattice stopped
 * mid-scan) is recorded as interrupted, and any scanner it may have left behind is stopped.
 */
async function leftovers(
  id: string,
  name: string,
  state: ScanState,
  deps: Pick<Deps, "now" | "random" | "alert" | "stopStray">,
  w?: ScanWatch,
): Promise<void> {
  const l = live();
  if (!(state.running && !l.active.has(id)) && !state.strays?.length) return;
  if (state.running && !l.active.has(id)) {
    const r = state.running;
    // A run that never reached its location has nothing to stop.
    if (r.launchLocation) {
      (state.strays ??= []).push({
        marker: r.marker,
        location: r.launchLocation,
        sshUser: r.sshUser,
        pid: r.pid,
      });
    }
    state.running = undefined;
    state.last = {
      runId: r.runId,
      outcome: "interrupted",
      startedAt: r.startedAt,
      endedAt: deps.now(),
      reason: "Lattice stopped while this run was going.",
    };
    state.nextDue = deps.now();
    await logEvent({ watch: name, event: "interrupted", run: r.runId });
    if (w) await record(w, { event: "end", ...state.last });
  }
  if (state.strays?.length) {
    const left: Stray[] = [];
    for (const stray of state.strays) {
      try {
        const stopped = await deps.stopStray(stray);
        if (stopped)
          await logEvent({ watch: name, event: "stray-stopped", location: stray.location });
      } catch (e) {
        left.push(stray);
        await logEvent({ watch: name, event: "stray-failed", message: message(e) });
      }
    }
    state.strays = left.length ? left : undefined;
  }
  await saveState(id, state).catch(() => undefined);
}

/**
 * At start, before the first tick: every scan watch's leftovers, including watches no longer
 * in the settings, so no scanner from before keeps running unseen.
 */
export async function reconcileScans(watches: ScanWatch[], deps: Deps): Promise<void> {
  const byId = new Map(watches.map((w) => [w.id, w]));
  for (const id of await idsWith("scanstate")) {
    try {
      const state = await loadState(id);
      if (!state.running && !state.strays?.length) continue;
      const w = byId.get(id);
      await leftovers(id, w?.name ?? id, state, deps, w);
    } catch (e) {
      await logEvent({ event: "reconcile-failed", message: message(e) });
    }
  }
}

/**
 * Lattice is stopping: stop every running scan, record watch runs as interrupted, and wait
 * for that to be written down.
 */
/** Wait for what the scheduler is doing in the background (a run's end, a pid write). */
export async function settledScans(): Promise<void> {
  const l = live();
  while (l.pending.size) await Promise.allSettled([...l.pending]);
}

export async function shutdownScans(): Promise<void> {
  const l = live();
  const runner = await import("@/lib/scan/runner.server");
  await runner.stopAll("interrupted");
  await Promise.allSettled([...l.pending]);
}

/** One pass over the scan watches: start those whose time has come and whose location is free. */
export async function scheduleScans(watches: ScanWatch[], deps: Deps): Promise<void> {
  const l = live();
  l.queued.clear();
  if (scanOff() || monitorOff()) return;
  const now = deps.now();
  const due: { w: ScanWatch; state: ScanState }[] = [];
  for (const w of watches) {
    if (l.active.has(w.id)) continue;
    let state: ScanState;
    try {
      state = await loadState(w.id);
    } catch (e) {
      await logEvent({ watch: w.name, event: "error", message: message(e) });
      continue;
    }
    await leftovers(w.id, w.name, state, deps);
    if (state.nextDue == null || now >= state.nextDue) due.push({ w, state });
  }
  due.sort((a, b) => (a.state.nextDue ?? 0) - (b.state.nextDue ?? 0));
  for (const { w, state } of due) {
    // Quiet hours: nothing starts until the window ends.
    const quietUntil = w.quiet ? quietEnd(w.quiet, now) : null;
    if (quietUntil != null) {
      state.nextDue = quietUntil;
      await saveState(w.id, state).catch((e) =>
        logEvent({ watch: w.name, event: "save-failed", message: message(e) }),
      );
      continue;
    }
    if (l.launching.has(w.location) || deps.runningAt(w.location)) {
      l.queued.add(w.id);
      continue;
    }
    l.launching.add(w.location);
    try {
      await start(w, state, deps);
    } finally {
      l.launching.delete(w.location);
    }
  }
}

export type ScanStatus = {
  state: "running" | "queued" | "waiting";
  nextDue?: number;
  failStreak: number;
  last?: LastRun;
  runningSince?: number;
};

/** What the Watches panel shows for a scan watch. */
export async function scanStatus(w: ScanWatch): Promise<ScanStatus> {
  const l = live();
  const state = await loadState(w.id).catch(() => null);
  return {
    state:
      l.active.has(w.id) || state?.running ? "running" : l.queued.has(w.id) ? "queued" : "waiting",
    nextDue: state?.nextDue,
    failStreak: state?.failStreak ?? 0,
    last: state?.last,
    runningSince: state?.running?.startedAt,
  };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** How long a VM gets to boot and answer SSH after Lattice starts it. */
const VM_BOOT_MS = 3 * 60_000;

export async function prepare(w: ScanWatch, via: string | undefined): Promise<{ via?: string }> {
  const { findLocation, locationDetail, startLocation, HOST_OS } =
    await import("@/lib/scan/locations.server");
  const loc = await findLocation(w.location);
  if (loc.kind === "wsl" && loc.state !== "running") {
    // With the terminal closed a distro is normally stopped; on Windows nmap and BBOT run there.
    await startLocation(loc.id);
  } else if (loc.kind === "vbox" && loc.state !== "running") {
    if (!w.startVm) {
      throw new Error(`${loc.name} is turned off, and this watch doesn't start it (startVm).`);
    }
    await startLocation(loc.id);
    // Give it time to boot and answer on SSH.
    const until = Date.now() + VM_BOOT_MS;
    for (;;) {
      const detail = await locationDetail(loc.id, w.sshUser, true);
      if (detail.ok) break;
      if (detail.needs !== "ssh-down" && detail.needs !== "start") throw new Error(detail.reason);
      if (Date.now() > until)
        throw new Error(`${loc.name} started but didn't answer on SSH in time.`);
      await sleep(10_000);
    }
  }
  if (loc.kind === "local" && HOST_OS === "windows" && w.engine !== "builtin" && via) {
    const distro = await findLocation(`wsl:${via}`);
    if (distro.state !== "running") await startLocation(distro.id);
    return { via: distro.name };
  }
  return {};
}

/**
 * Whether a run that exited cleanly is complete, and if so, fold it into the inventory.
 * BBOT must say so in its closing SCAN event; the built-in scanner and nmap say so by exiting
 * cleanly (nmap also in its closing `finished` element).
 */
export async function settle(
  w: ScanWatch,
  runId: string,
  end: JobEnd,
): Promise<Awaited<ReturnType<Deps["settle"]>>> {
  const { RunReader, isFinished } = await import("@/lib/monitor/inventory");
  const { recordWatchRun } = await import("@/lib/monitor/watches.server");
  if (w.engine === "nmap") {
    const { nmapFacts } = await import("@/lib/monitor/nmapfacts");
    const read = nmapFacts(end.output, w.targets);
    if (!read.ok) return { complete: false, reason: read.error };
    if (!read.complete) return { complete: false, reason: read.reason };
    const res = await recordWatchRun(w, read.facts, {
      key: runId,
      file: `${runId}.xml`,
      size: end.output.length,
      at: read.facts.scan.at ?? end.endedAt,
    });
    shootAfter(w, runId, read.facts.extras.keys());
    return { complete: true, empty: res.hosts === 0, ...res };
  }
  const reader = new RunReader();
  reader.push(end.output.endsWith("\n") ? end.output : `${end.output}\n`);
  const facts = reader.finish();
  if (w.engine === "bbot" && !isFinished(facts.scan)) {
    return { complete: false, reason: "BBOT did not report the scan as finished." };
  }
  if (w.engine === "builtin") {
    facts.scan = { ...facts.scan, seeds: w.targets, status: "FINISHED", at: end.endedAt };
  }
  const res = await recordWatchRun(w, facts, {
    key: facts.scan.id || runId,
    file: `${runId}.ndjson`,
    size: end.output.length,
    at: facts.scan.at ?? end.endedAt,
  });
  shootAfter(w, runId, facts.extras.keys());
  return { complete: true, empty: res.hosts === 0, ...res };
}

/**
 * After a finished run, screenshots of the web pages the watch's `screenshots` list names,
 * in the background (shutdown waits for it). Each page must be inside the scope file, as the
 * scan was; a page is kept again only when it looks different, and that is sent as a notice.
 */
function shootAfter(w: ScanWatch, runId: string, keys: Iterable<string>): void {
  if (!w.screenshots.length) return;
  const web = [...keys].filter((k) => k.startsWith("web:")).map((k) => k.slice(4));
  const l = live();
  const done = (async () => {
    const { MAX_SHOT_URLS, pickUrls, reportText } = await import("@/lib/shots/shots");
    const urls = pickUrls(web, w.screenshots).slice(0, MAX_SHOT_URLS);
    if (!urls.length) return;
    const { takeShots } = await import("@/lib/shots/shots.server");
    let text: string;
    let changed: string[] = [];
    try {
      const report = await takeShots({ urls, program: w.program, by: "watch" });
      text = reportText(report);
      changed = report.results.filter((r) => r.state === "changed").map((r) => r.url);
    } catch (e) {
      text = `Screenshots weren't taken: ${message(e)}`;
    }
    await record(w, { event: "shots", runId, text });
    if (changed.length) {
      const { sendNotice } = await import("@/lib/monitor/watches.server");
      await sendNotice(
        w,
        `${changed.length} ${changed.length === 1 ? "page looks" : "pages look"} different: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", …" : ""}`,
      ).catch(() => undefined);
    }
  })().catch((e) => logEvent({ watch: w.name, event: "shots-failed", message: message(e) }));
  l.pending.add(done);
  void done.finally(() => l.pending.delete(done));
}

/** The real thing: the runner's launch, and what a finished run is worth. */
async function realDeps(): Promise<Deps> {
  const runner = await import("@/lib/scan/runner.server");
  return {
    launch: runner.launch,
    runningAt: runner.runningAt,
    release: runner.releaseJob,
    prepare,
    now: Date.now,
    random: Math.random,
    settle,
    stopStray,
    resolve: async (name) => {
      const { lookup } = await import("node:dns/promises");
      return (await lookup(name, { all: true, verbatim: true })).map((a) => a.address);
    },
    alert: async (w, text) => {
      const { sendNotice } = await import("@/lib/monitor/watches.server");
      await sendNotice(w, text);
    },
  };
}

async function stopStray(stray: Stray): Promise<number> {
  const { listLocations, stopMarked } = await import("@/lib/scan/locations.server");
  const loc = (await listLocations(true)).find((l) => l.id === stray.location);
  // A distro or VM that is gone, or turned off, runs nothing.
  if (!loc) return 0;
  return stopMarked(loc, stray.marker, stray.sshUser, stray.pid);
}

/** At start: stop what an earlier Lattice left running. Never throws. */
export async function reconcileOnStart(watches: ScanWatch[]): Promise<void> {
  try {
    await reconcileScans(watches, await realDeps());
  } catch (e) {
    await logEvent({ event: "reconcile-failed", message: message(e) });
  }
}

/** One tick for the scan watches in the settings. Never throws. */
export async function runScanWatches(watches: ScanWatch[]): Promise<void> {
  try {
    await scheduleScans(watches, await realDeps());
  } catch (e) {
    await logEvent({ event: "scheduler-failed", message: message(e) });
  }
}

/** For tests: forget everything held in memory. */
export function resetScheduler(): void {
  g.__latticeScheduler = undefined;
}

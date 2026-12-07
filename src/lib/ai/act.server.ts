/**
 * What an AI tool connected to Lattice may set going (see mcp.server.ts): a scan, the takeover
 * check and the search for real servers behind a CDN. These contact targets, so they are held
 * tighter than the same things on the page:
 *
 * - Off unless Lattice was started with `LATTICE_AI_SCAN=on`. The AI client asks the person
 *   before each call (these tools are marked as acting), which stands in for the page's tick.
 * - Any target the person asks for. A scope file (LATTICE_SCOPE) still holds every scan.
 * - For a project with scope rules, only what those rules cover: out is refused, and so is
 *   unlisted; a private address must be covered too (the page lets one through).
 * - The program's rate and header go with every request, as they do for Run scan.
 * - A scan is started like one from the Run panel, so it shows in the page's Run tab and run
 *   log ("An AI tool"), and its output is kept in its project, or in "AI scans" when none was
 *   named, where the AI can read it.
 * - The AI can stop only the scans it started.
 */
import { MAX_TAKEOVER_NAMES } from "@/lib/graph/takeover";
import { MAX_CANDIDATES, MAX_FRONTED, originTargets } from "@/lib/geo/origin";
import { programFromRules, tidyProgram, type ProgramRules } from "@/lib/scan/program";
import { checkScope, parseScopeFile } from "@/lib/scan/scopefile";
import { SCAN_OFF, scanOff } from "@/lib/scan/switches";
import { parseTarget, type Target } from "@/lib/scan/target";
import type { Engine, JobView } from "@/lib/scan/types";
import { graphOf, programOf, setOf, type Program } from "@/lib/ai/tools.server";

export const AI_SCAN_OFF =
  "Starting scans from an AI tool is off. Start Lattice with LATTICE_AI_SCAN=on to allow it (docs/ai.md).";

export const aiScanOn = () => /^(1|on|true|yes)$/i.test(process.env.LATTICE_AI_SCAN?.trim() ?? "");

/** The scans the AI started, and the project each one's output goes to. */
const started = new Map<string, { projectId: string; name: string }>();

type Rules = { text: string; program?: ProgramRules; scope: ReturnType<typeof parseScopeFile> };

/** Where an AI scan named with no project is kept. */
export const AI_PROJECT = "AI scans";

function mayAct() {
  if (!aiScanOn()) throw new Error(AI_SCAN_OFF);
  if (scanOff()) throw new Error(SCAN_OFF);
}

/**
 * A program's scope rules, read for acting on: null when it has none (then anything may be
 * scanned), refused when a line can't be read, since a mistyped exclusion must not let more
 * through.
 */
async function rulesOf(p: Program): Promise<Rules | null> {
  const text = (await setOf(p))?.rules ?? "";
  const lines = programFromRules(text);
  const scope = parseScopeFile(lines.rest);
  const problems = [...scope.problems, ...lines.problems];
  if (problems.length) {
    throw new Error(
      `The scope rules of "${p.name}" have a line Lattice can't read: ${problems[0]}`,
    );
  }
  if (!scope.rules.length && !lines.program) return null;
  return { text, program: tidyProgram(lines.program), scope };
}

async function rulesFor(programId: string): Promise<{ p: Program; rules: Rules | null }> {
  mayAct();
  const p = await programOf(programId);
  return { p, rules: await rulesOf(p) };
}

/** The project an AI scan is kept in: the one named, or "AI scans", made the first time. */
async function keepIn(p: Program | null): Promise<string> {
  if (p?.kind === "project") return p.program.slice("project:".length);
  const { createProject, listProjects } = await import("@/lib/project/projects.server");
  const have = (await listProjects()).find((x) => x.name === AI_PROJECT);
  return have ? have.id : (await createProject(AI_PROJECT)).id;
}

/**
 * Whether the rules cover a target, for an AI: as for a hand scan with scope rules, except that
 * a private address is no exception. With no scope rules, any target. Null when covered, else
 * why not.
 */
export function refusal(target: string, engine: Engine, rules: Rules | null): string | null {
  const parsed = parseTarget(target);
  if (!parsed.ok) return `${target.slice(0, 80)}: ${parsed.error}`;
  if (!rules?.scope.rules.length) return null;
  const strict = { ...parsed.target, private: false } as Target;
  const verdict = checkScope(strict, engine, rules.scope, "scan", "rules");
  return verdict.ok ? null : verdict.reason;
}

function heldTo(names: string[], rules: Rules | null): { kept: string[]; refused: string[] } {
  const kept: string[] = [];
  const refused: string[] = [];
  for (const n of names) (refusal(n, "builtin", rules) ? refused : kept).push(n);
  return { kept, refused };
}

/** Where scans can run: This PC, WSL distros and VMs, with the tools each has. */
export async function locations() {
  if (!aiScanOn()) throw new Error(AI_SCAN_OFF);
  const { runnerInfo } = await import("@/lib/scan/runner.server");
  const info = await runnerInfo(false);
  if (!info.enabled) return { enabled: false, reason: info.reason };
  return {
    enabled: true,
    locations: info.locations.map((l) => ({
      location: l.id,
      name: l.label,
      kind: l.kind,
      state: l.state,
      ...(l.problem ? { problem: l.problem } : {}),
    })),
    running: info.jobs
      .filter((j) => j.state === "running")
      .map((j) => ({ id: j.id, location: j.location, target: j.target })),
  };
}

const short = (j: JobView, withLog = true) => ({
  id: j.id,
  state: j.state,
  engine: j.engine,
  target: j.target,
  location: j.locationLabel,
  ...(j.profile ? { profile: j.profile } : {}),
  startedAt: new Date(j.startedAt).toISOString(),
  ...(j.endedAt ? { endedAt: new Date(j.endedAt).toISOString() } : {}),
  events: j.events,
  ...(j.error ? { error: j.error } : {}),
  ...(j.partial ? { partial: true } : {}),
  ...(withLog ? { log: j.log.slice(-20) } : {}),
});

export async function scan(args: {
  program?: string;
  target: string;
  engine: Engine;
  location?: string;
  sshUser?: string;
  nmapProfile?: string;
  bbotPreset?: string;
  ports?: string;
  timing?: string;
  skip?: string;
  iface?: string;
  rate?: number;
  header?: string;
}) {
  mayAct();
  const { p, rules } = args.program
    ? await rulesFor(args.program)
    : { p: null, rules: null as Rules | null };
  const why = refusal(args.target, args.engine, rules);
  if (why)
    throw new Error(
      `Not scanned: ${why} Only what the program's scope rules cover may be scanned for it.`,
    );
  const { handInput, launch } = await import("@/lib/scan/runner.server");
  const { addProjectRun } = await import("@/lib/project/projects.server");
  const projectId = await keepIn(p);
  const name = `${args.engine} ${args.target} (AI)`;
  // A project's own rate and header win; otherwise what the AI was told to send.
  const asked =
    args.rate || args.header?.trim() ? { rate: args.rate, header: args.header } : undefined;
  const job = await launch(
    handInput({
      location: args.location ?? "local",
      sshUser: args.sshUser,
      engine: args.engine,
      target: args.target,
      authorized: true,
      nmapProfile: args.nmapProfile,
      bbotPreset: args.bbotPreset,
      ports: args.ports,
      timing: args.timing,
      skip: args.skip,
      iface: args.iface,
      program: rules?.program ?? asked,
    } as Parameters<typeof handInput>[0]),
    {
      origin: "hand",
      by: "ai",
      // The person allowed this call in their AI client; any rules were checked above and are
      // checked again inside, and a scope file holds it as for every scan.
      permission: true,
      ...(rules ? { pageRules: rules.text } : {}),
      onEnd: (end) => {
        const output = end.output;
        if (!output?.trim()) return;
        void addProjectRun(projectId, name, output).catch(() => {
          // The scan still shows in the Run tab; only keeping it in the project failed.
        });
      },
    },
  );
  started.set(job.id, { projectId, name });
  return {
    ...short(job),
    note: `Started. Ask lattice_scan_status for its progress. When it ends, its output is kept in ${p?.kind === "project" ? `"${p.name}"` : `the project "${AI_PROJECT}"`} as a new run, which the other tools read.`,
  };
}

function mine(id: string) {
  if (!started.has(id)) {
    throw new Error(
      "That isn't a scan this AI connection started, so it can't be read or stopped here.",
    );
  }
}

export async function scanStatus(args: { id: string; since?: number }) {
  if (!aiScanOn()) throw new Error(AI_SCAN_OFF);
  mine(args.id);
  const { jobStatus } = await import("@/lib/scan/runner.server");
  const job = jobStatus(args.id, args.since != null, args.since);
  if (!job) throw new Error("Lattice no longer has that scan.");
  return {
    ...short(job),
    outputSize: job.outputSize ?? 0,
    ...(job.output != null ? { output: job.output.slice(0, 100_000) } : {}),
    ...(job.state !== "running"
      ? { kept: `In the project as "${started.get(args.id)!.name}" (see lattice_runs).` }
      : {}),
  };
}

export async function scanStop(args: { id: string }) {
  if (!aiScanOn()) throw new Error(AI_SCAN_OFF);
  mine(args.id);
  const { stopJob } = await import("@/lib/scan/runner.server");
  const job = stopJob(args.id);
  if (!job) throw new Error("Lattice no longer has that scan.");
  return short(job);
}

export async function takeoverCheck(args: { program?: string; names: string[] }) {
  mayAct();
  const { rules } = args.program ? await rulesFor(args.program) : { rules: null };
  const { kept, refused } = heldTo(
    [...new Set(args.names.map((n) => n.trim().toLowerCase()))].slice(0, MAX_TAKEOVER_NAMES),
    rules,
  );
  if (!kept.length) throw new Error("None of those names is covered by the program's scope rules.");
  const { checkTakeovers } = await import("@/lib/graph/takeover.server");
  const report = await checkTakeovers(kept, rules?.program);
  return {
    ...report,
    ...(refused.length ? { notChecked: refused, why: "not covered by the scope rules" } : {}),
  };
}

/** Look for the real servers behind the CDN names in a program's newest run, in its scope. */
export async function findOrigins(args: { program: string; run?: string }) {
  const { p, rules } = await rulesFor(args.program);
  const { graph } = await graphOf(p, args.run);
  const t = originTargets(graph);
  const names = heldTo(
    t.fronted.map((f) => f.name),
    rules,
  );
  const addrs = heldTo(t.candidates, rules);
  if (!names.kept.length) {
    throw new Error(
      t.fronted.length
        ? "None of the names behind a CDN is covered by the program's scope rules."
        : "No name in that run sits behind a CDN.",
    );
  }
  const { findOrigins: run } = await import("@/lib/geo/origin.server");
  const report = await run(
    names.kept.slice(0, MAX_FRONTED),
    addrs.kept.slice(0, MAX_CANDIDATES),
    rules?.program,
  );
  const left = names.refused.length + addrs.refused.length;
  return {
    ...report,
    ...(left
      ? { notChecked: [...names.refused, ...addrs.refused], why: "not covered by the scope rules" }
      : {}),
  };
}

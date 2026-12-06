/**
 * What an AI tool connected to Lattice may set going (see mcp.server.ts): a scan, the takeover
 * check and the search for real servers behind a CDN. These contact targets, so they are held
 * tighter than the same things on the page:
 *
 * - Off unless Lattice was started with `LATTICE_AI_SCAN=on`.
 * - Only for a project with scope rules, and only at what those rules cover. Out is refused,
 *   and so is unlisted; a private address must be covered too (the page lets one through).
 *   No tick stands in for the rules: the AI can't say it has permission.
 * - The program's rate and header go with every request, as they do for Run scan.
 * - A scan is started like one from the Run panel, so it shows in the page's Run tab and run
 *   log ("An AI tool"), and its output is kept in the project, where the AI can read it.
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

/** A project's scope rules, read for acting on: refused when there are none or one is unreadable. */
async function rulesFor(programId: string): Promise<{ p: Program; rules: Rules }> {
  if (!aiScanOn()) throw new Error(AI_SCAN_OFF);
  if (scanOff()) throw new Error(SCAN_OFF);
  const p = await programOf(programId);
  if (p.kind !== "project") {
    throw new Error("An AI tool can only start scans for a project, which holds the scope rules.");
  }
  const text = (await setOf(p))?.rules ?? "";
  const lines = programFromRules(text);
  const scope = parseScopeFile(lines.rest);
  if (!scope.rules.length) {
    throw new Error(
      `"${p.name}" has no scope rules, so nothing in it may be scanned from an AI tool. Add the program's scope in Nodes → Scope rules while the project is open.`,
    );
  }
  const problems = [...scope.problems, ...lines.problems];
  if (problems.length) {
    throw new Error(
      `The scope rules of "${p.name}" have a line Lattice can't read: ${problems[0]}`,
    );
  }
  return { p, rules: { text, program: tidyProgram(lines.program), scope } };
}

/**
 * Whether the rules cover a target, for an AI: as for a hand scan with scope rules, except that
 * a private address is no exception. Null when covered, else why not.
 */
export function refusal(target: string, engine: Engine, rules: Rules): string | null {
  const parsed = parseTarget(target);
  if (!parsed.ok) return `${target.slice(0, 80)}: ${parsed.error}`;
  const strict = { ...parsed.target, private: false } as Target;
  const verdict = checkScope(strict, engine, rules.scope, "scan", "rules");
  return verdict.ok ? null : verdict.reason;
}

function heldTo(names: string[], rules: Rules): { kept: string[]; refused: string[] } {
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
  program: string;
  target: string;
  engine: Engine;
  location?: string;
  nmapProfile?: string;
  bbotPreset?: string;
  ports?: string;
}) {
  const { p, rules } = await rulesFor(args.program);
  const why = refusal(args.target, args.engine, rules);
  if (why)
    throw new Error(
      `Not scanned: ${why} Only what the program's scope rules cover may be scanned.`,
    );
  const { launch } = await import("@/lib/scan/runner.server");
  const { addProjectRun } = await import("@/lib/project/projects.server");
  const projectId = p.program.slice("project:".length);
  const name = `${args.engine} ${args.target} (AI)`;
  const job = await launch(
    {
      location: args.location ?? "local",
      engine: args.engine,
      targets: [args.target],
      ...(args.nmapProfile ? { nmapProfile: args.nmapProfile } : {}),
      ...(args.bbotPreset ? { bbotPreset: args.bbotPreset } : {}),
      ...(args.ports ? { ports: args.ports } : {}),
      ...(rules.program ? { program: rules.program } : {}),
    } as Parameters<typeof launch>[0],
    {
      origin: "hand",
      by: "ai",
      // The rules are the permission: they were checked above and are checked again inside.
      permission: true,
      pageRules: rules.text,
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
    note: "Started. Ask lattice_scan_status for its progress. When it ends, its output is kept in the project as a new run, which the other tools read.",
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

export async function takeoverCheck(args: { program: string; names: string[] }) {
  const { rules } = await rulesFor(args.program);
  const { kept, refused } = heldTo(
    [...new Set(args.names.map((n) => n.trim().toLowerCase()))].slice(0, MAX_TAKEOVER_NAMES),
    rules,
  );
  if (!kept.length) throw new Error("None of those names is covered by the program's scope rules.");
  const { checkTakeovers } = await import("@/lib/graph/takeover.server");
  const report = await checkTakeovers(kept, rules.program);
  return {
    ...report,
    ...(refused.length ? { notChecked: refused, why: "not covered by the scope rules" } : {}),
  };
}

/** Look for the real servers behind the CDN names in a program's newest run, in scope only. */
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
    rules.program,
  );
  const left = names.refused.length + addrs.refused.length;
  return {
    ...report,
    ...(left
      ? { notChecked: [...names.refused, ...addrs.refused], why: "not covered by the scope rules" }
      : {}),
  };
}

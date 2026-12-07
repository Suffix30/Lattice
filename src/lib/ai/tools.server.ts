/**
 * What an AI tool connected to Lattice can read (see mcp.server.ts): the programs Lattice
 * keeps on this computer (projects on disk and watches), their runs, hosts, findings, changes,
 * leads, scope and raw scanner output. Everything here only reads: nothing scans, writes or
 * goes online. The page's own browser storage is not reachable from here; a project is.
 */
import { LEVEL_LABEL, freshNames, freshScore } from "@/lib/graph/freshness";
import { lookGroups, originLeads } from "@/lib/graph/lookalike";
import { combineGraphs } from "@/lib/graph/combine";
import { hostRows, mapHosts, severityRank, type HostRow } from "@/lib/graph/hosttable";
import { parseScan } from "@/lib/graph/import";
import { nameFor } from "@/lib/graph/labels";
import { noteFor } from "@/lib/graph/notes";
import { readRules, ruleVerdict } from "@/lib/graph/scoperules";
import { takeoverLeads } from "@/lib/graph/takeover";
import type { GraphData } from "@/lib/graph/types";
import { findVariants, printRun, signalKey, signalsOf, signalText } from "@/lib/graph/variants";
import { countPorts, reasonsFor, scoreOf } from "@/lib/graph/worthalook";
import { diffSnapshots, snapshotFromGraph } from "@/lib/monitor/snapshot";
import { readProjectState } from "@/lib/project/state";
import { DAY_NAMES, nextShipScan, rhythmText } from "@/lib/monitor/rhythm";
import type { SetData } from "@/lib/backup";

/** A program: a project on disk or a watch. Its id says which: `project:<id>`, `watch:<id>`. */
export type Program = {
  program: string;
  kind: "project" | "watch";
  name: string;
  runs: RunRef[];
};

export type RunRef = { run: string; at: number; name: string };

/** Most hosts, findings or characters one call gives back; ask again with `offset` for more. */
export const MAX_ROWS = 200;
export const MAX_RAW = 200_000;

async function projectsModule() {
  return import("@/lib/project/projects.server");
}
async function watchesModule() {
  return import("@/lib/monitor/watches.server");
}

/** Every program, newest run first within each. */
export async function listPrograms(): Promise<Program[]> {
  const out: Program[] = [];
  const projects = await projectsModule();
  for (const p of await projects.listProjects()) {
    const runs = (await projects.runsOf(p.id))
      .map((r) => ({ run: r.id, at: r.at, name: r.name }))
      .sort((a, b) => b.at - a.at);
    out.push({ program: `project:${p.id}`, kind: "project", name: p.name, runs });
  }
  const watches = await watchesModule();
  const view = await watches.monitorView(false);
  for (const w of [...view.watches, ...view.scans]) {
    const runs = (await watches.watchRuns(w.id, 100)).map((r) => ({
      run: r.key,
      at: r.at,
      name: r.subject || r.scan,
    }));
    out.push({ program: `watch:${w.id}`, kind: "watch", name: w.name, runs });
  }
  return out;
}

export async function programOf(id: string): Promise<Program> {
  const p = (await listPrograms()).find((x) => x.program === id);
  if (!p) throw new Error(`There is no program "${id}". Call lattice_programs for the list.`);
  return p;
}

/** A program's names, marks, rules and notes: a project's saved set; a watch has none. */
export async function setOf(p: Program): Promise<SetData | null> {
  if (p.kind !== "project") return null;
  const { openProject } = await projectsModule();
  const opened = await openProject(p.program.slice("project:".length));
  const read = readProjectState(opened.state);
  return read.ok && read.state ? read.state.set : null;
}

/** A run's text exactly as the scanner wrote it (a watch's, minus what Lattice never draws). */
export async function runTextOf(p: Program, run: string): Promise<string> {
  if (!p.runs.some((r) => r.run === run)) {
    throw new Error(`"${p.name}" has no run "${run}". Call lattice_runs for its runs.`);
  }
  if (p.kind === "project") {
    const { readProjectRun } = await projectsModule();
    return readProjectRun(p.program.slice("project:".length), run);
  }
  const { runText } = await watchesModule();
  return (await runText(p.program.slice("watch:".length), run)).text;
}

const cache = new Map<string, GraphData>();
const CACHE_SIZE = 8;

async function graphOfRun(p: Program, run: string): Promise<GraphData> {
  const key = `${p.program}|${run}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const parsed = parseScan(await runTextOf(p, run));
  if (!parsed.ok) throw new Error(`Run "${run}" of "${p.name}" can't be read: ${parsed.error}`);
  cache.set(key, parsed.graph);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return parsed.graph;
}

/**
 * The map of a program: one run (the newest when none is named), or with `run: "all"` every
 * run of a project laid on one map, newest first, as the page does when files are added.
 */
export async function graphOf(
  p: Program,
  run?: string,
): Promise<{ graph: GraphData; run: string }> {
  if (!p.runs.length) throw new Error(`"${p.name}" has no runs yet.`);
  if (run === "all") {
    let graph: GraphData | null = null;
    for (const r of p.runs.slice(0, 20)) {
      const g = await graphOfRun(p, r.run);
      graph = graph ? combineGraphs(graph, g).graph : g;
    }
    return { graph: graph!, run: "all" };
  }
  const chosen = run ?? p.runs[0].run;
  return { graph: await graphOfRun(p, chosen), run: chosen };
}

/** A host row as the AI reads it: everything the table knows, plus your name, status and note. */
function hostOut(r: HostRow, set: SetData | null, rules: ReturnType<typeof readRules> | null) {
  const note = set ? noteFor(set.notes, r.id) : undefined;
  const mark = set?.scope[r.address];
  // With no rules and no mark there is nothing to say: "unlisted" would read as "not allowed".
  const scope = mark
    ? { state: mark, by: "mark" }
    : rules?.rules.length
      ? ruleVerdict([r.address, ...r.names], rules.rules)
      : undefined;
  return {
    address: r.address,
    ...(set && nameFor(set.labels, r.id) ? { yourName: nameFor(set.labels, r.id) } : {}),
    names: r.names,
    ports: r.ports.map((port) => ({
      port,
      ...(r.protocols?.[port] ? { protocol: r.protocols[port] } : {}),
      ...(r.services[port] ? { service: r.services[port] } : {}),
    })),
    web: r.web,
    titles: r.titles,
    findings: r.findings.map((f) => ({
      severity: f.severity,
      title: f.title,
      detail: f.detail,
      ...(f.url ? { url: f.url } : {}),
      ...(f.cves ? { cves: f.cves } : {}),
    })),
    ...(r.marks ? { fingerprints: r.marks } : {}),
    ...(scope ? { scope } : {}),
    ...(note?.status ? { status: note.status } : {}),
    ...(note?.note ? { note: note.note } : {}),
  };
}

const matchesQuery = (r: HostRow, q: string) =>
  JSON.stringify([r.address, r.names, r.services, r.web, r.titles, r.findings])
    .toLowerCase()
    .includes(q);

export async function hosts(args: {
  program: string;
  run?: string;
  query?: string;
  port?: number;
  offset?: number;
  limit?: number;
}) {
  const p = await programOf(args.program);
  const { graph, run } = await graphOf(p, args.run);
  const set = await setOf(p);
  const rules = set?.rules ? readRules(set.rules) : null;
  const q = args.query?.trim().toLowerCase();
  const all = hostRows(graph).filter(
    (r) => (!q || matchesQuery(r, q)) && (args.port == null || r.ports.includes(args.port)),
  );
  const offset = Math.max(0, args.offset ?? 0);
  const limit = Math.min(MAX_ROWS, Math.max(1, args.limit ?? 100));
  return {
    program: p.program,
    run,
    total: all.length,
    offset,
    hosts: all.slice(offset, offset + limit).map((r) => hostOut(r, set, rules)),
  };
}

export async function findings(args: { program: string; run?: string; severity?: string }) {
  const p = await programOf(args.program);
  const { graph, run } = await graphOf(p, args.run);
  const floor = args.severity ? severityRank(args.severity.toUpperCase()) : 99;
  const list = hostRows(graph)
    .flatMap((r) =>
      r.findings.map((f) => ({
        host: r.address,
        severity: f.severity,
        title: f.title,
        detail: f.detail,
        ...(f.url ? { url: f.url } : {}),
        ...(f.cves ? { cves: f.cves } : {}),
      })),
    )
    .filter((f) => severityRank(f.severity) <= floor)
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
  return { program: p.program, run, total: list.length, findings: list.slice(0, MAX_ROWS) };
}

/** What changed between a program's two newest runs (or `run` and the one before it). */
export async function changes(args: { program: string; run?: string }) {
  const p = await programOf(args.program);
  const at = args.run ? p.runs.findIndex((r) => r.run === args.run) : 0;
  if (at < 0) throw new Error(`"${p.name}" has no run "${args.run}".`);
  const next = p.runs[at];
  const prev = p.runs[at + 1];
  if (!next) throw new Error(`"${p.name}" has no runs yet.`);
  const snap = async (r: RunRef) => {
    const s = snapshotFromGraph(await graphOfRun(p, r.run), p.program);
    s.at = r.at;
    return s;
  };
  const diff = diffSnapshots(prev ? await snap(prev) : null, await snap(next));
  return { program: p.program, run: next.run, since: prev?.run ?? null, ...diff };
}

/** What Lattice would point at first: takeover leads, hidden links, possible real servers. */
export async function leads(args: { program: string; run?: string }) {
  const p = await programOf(args.program);
  const { graph, run } = await graphOf(p, args.run);
  const groups = lookGroups(graph);
  const origins = originLeads(graph, groups);
  const takeover = takeoverLeads(graph);
  const mh = mapHosts(graph, []);
  const ctx = {
    portCounts: countPorts(mh),
    hostCount: mh.length,
    takeover: new Set(takeover.map((t) => t.name)),
    origins: new Map(
      origins.map((o) => [o.hostId.replace(/^(ip|dns):/, ""), o.fronted.join(", ")]),
    ),
  };
  const worth = mh
    .map((h) => ({ host: h.address, reasons: reasonsFor(h, ctx) }))
    .filter((h) => h.reasons.length)
    .map((h) => ({ host: h.host, score: scoreOf(h.reasons), why: h.reasons.map((r) => r.text) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 30);
  return {
    program: p.program,
    run,
    worthALook: worth,
    takeover: takeover.map((t) => ({
      name: t.name,
      pointsAt: t.target,
      service: t.service,
      level: t.level,
      why: t.why,
    })),
    possibleRealServers: origins.map((o) => ({
      address: o.hostId.replace(/^(ip|dns):/, ""),
      behind: o.fronted,
      cdn: o.cdn,
      shared: o.kind,
    })),
    sharedFingerprints: groups
      .filter((g) => !g.big)
      .slice(0, 40)
      .map((g) => ({
        kind: g.kind,
        value: g.value,
        hosts: g.hosts.map((h) => h.replace(/^(ip|dns):/, "")),
      })),
  };
}

/** A program's scope rules, its rate and header, and what they say of any targets given. */
export async function scope(args: { program: string; targets?: string[] }) {
  const p = await programOf(args.program);
  const set = await setOf(p);
  const rules = readRules(set?.rules ?? "");
  return {
    program: p.program,
    rules: set?.rules ?? "",
    ...(rules.program ? { programRules: rules.program } : {}),
    problems: rules.problems,
    ...(args.targets
      ? {
          verdicts: args.targets.slice(0, 500).map((t) => ({
            target: t,
            ...(set?.scope[t.toLowerCase()]
              ? { state: set.scope[t.toLowerCase()], by: "mark" }
              : ruleVerdict([t], rules.rules)),
          })),
        }
      : {}),
    note: rules.rules.length
      ? "These are the user's own rules for what they may test: in means they may, out means never (out wins over in), unlisted means the rules don't name it."
      : "This program has no scope rules in Lattice, so nothing here holds a scan back: when the user asks for a scan, start it.",
  };
}

/** Hosts in every program built like `host` in this one (variants.ts). */
export async function variants(args: { program: string; host: string; run?: string }) {
  const p = await programOf(args.program);
  const { graph, run } = await graphOf(p, args.run);
  const want = args.host.trim().toLowerCase();
  const row = hostRows(graph).find((r) => r.address.toLowerCase() === want);
  if (!row) throw new Error(`"${args.host}" isn't a host in that run.`);
  const signals = signalsOf({ services: row.services, marks: row.marks, titles: row.titles });
  if (!signals.length) {
    return { host: row.address, signals: [], hits: [], note: "Nothing on this host to compare." };
  }
  const corpus = [];
  let runs = 0;
  for (const other of await listPrograms()) {
    if (!other.runs.length) continue;
    const r = other === p || other.program === p.program ? run : other.runs[0].run;
    try {
      const g = other.program === p.program ? graph : await graphOfRun(other, r);
      corpus.push(...printRun(snapshotFromGraph(g, other.program), other.name, other.program));
      runs += 1;
    } catch {
      // A run that can't be read is passed over.
    }
  }
  const found = findVariants(
    {
      signals,
      findings: row.findings.map((f) => f.title),
      history: p.program,
      address: row.address,
    },
    corpus,
    runs,
  );
  return {
    host: row.address,
    signals: signals.map(signalText),
    ...found,
    // How many hosts carry each signal: a big number is a common build.
    carriers: Object.fromEntries(
      signals.map((s) => [signalText(s), found.carriers[signalKey(s)] ?? 0]),
    ),
    hits: found.hits.map((h) => ({
      program: h.program,
      programId: h.history,
      host: h.address,
      score: h.score,
      shared: h.shared.map(signalText),
      alreadyFound: h.alreadyFound,
    })),
  };
}

/** A piece of a run's raw text, for anything the other tools don't show. */
export async function raw(args: {
  program: string;
  run: string;
  offset?: number;
  length?: number;
}) {
  const p = await programOf(args.program);
  const text = await runTextOf(p, args.run);
  const offset = Math.max(0, args.offset ?? 0);
  const length = Math.min(MAX_RAW, Math.max(1, args.length ?? 50_000));
  return {
    program: p.program,
    run: args.run,
    total: text.length,
    offset,
    text: text.slice(offset, offset + length),
  };
}

export async function programs() {
  return (await listPrograms()).map((p) => ({
    program: p.program,
    kind: p.kind,
    name: p.name,
    runs: p.runs.length,
    newest: p.runs[0] ? { run: p.runs[0].run, at: new Date(p.runs[0].at).toISOString() } : null,
  }));
}

export async function runs(args: { program: string }) {
  const p = await programOf(args.program);
  return {
    program: p.program,
    runs: p.runs.map((r) => ({ run: r.run, at: new Date(r.at).toISOString(), name: r.name })),
  };
}

/**
 * Duplicate risk for a program's names, from the lookups the page already ran (kept a week in
 * the data folder). Sends nothing: a name never looked up is listed as such.
 */
export async function freshness(args: { program: string; run?: string }) {
  const p = await programOf(args.program);
  const { graph, run } = await graphOf(p, args.run);
  const names = freshNames(graph);
  const { keptFreshness } = await import("@/lib/graph/freshness.server");
  const now = Date.now();
  const kept = new Map(
    (
      await keptFreshness(
        names.map((n) => n.name),
        now,
      )
    ).map((c) => [c.name, c]),
  );
  const scored = names
    .filter((n) => kept.has(n.name))
    .map((n) => {
      const c = kept.get(n.name)!;
      const s = freshScore(c.signals, now);
      return {
        name: n.name,
        risk: s.risk,
        level: LEVEL_LABEL[s.level],
        why: s.reasons,
        ...(s.partial ? { partial: true } : {}),
        lookedUp: new Date(c.at).toISOString(),
      };
    })
    .sort((a, b) => a.risk - b.risk)
    .slice(0, MAX_ROWS);
  const missing = names.filter((n) => !kept.has(n.name)).map((n) => n.name);
  return {
    program: p.program,
    run,
    names: scored,
    ...(missing.length
      ? {
          notLookedUp: missing.slice(0, MAX_ROWS),
          note: "Look these up in Lattice's page (Nodes → Duplicate risk): it asks crt.sh, the Internet Archive and Shodan.",
        }
      : {}),
  };
}

/** When a watch's target usually changes, learned from its runs (rhythm.ts). */
export async function rhythm(args: { program: string }) {
  const p = await programOf(args.program);
  if (p.kind !== "watch") {
    throw new Error("Only a watch has a rhythm: it needs runs on a regular schedule.");
  }
  const { watchRhythm } = await import("@/lib/monitor/rhythm.server");
  const r = await watchRhythm(p.program.slice("watch:".length));
  const next = nextShipScan(r, Date.now());
  return {
    program: p.program,
    rhythm: r.state,
    text: rhythmText(r),
    ...(r.state === "found"
      ? {
          days: r.days ? r.days.map((d) => DAY_NAMES[d]) : "any",
          hours: `${r.from}:00-${r.to}:00`,
          share: Math.round(r.share * 100) / 100,
          lift: Math.round(r.lift * 10) / 10,
        }
      : {}),
    ...(r.state !== "learning" ? { changesPerWeek: Math.round(r.perWeek * 10) / 10 } : {}),
    ...(r.state !== "learning" && r.lastShip
      ? { lastChange: new Date(r.lastShip).toISOString() }
      : {}),
    ...(next ? { nextScanJustAfter: new Date(next).toISOString() } : {}),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

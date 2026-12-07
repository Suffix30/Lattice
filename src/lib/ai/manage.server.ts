/**
 * The rest of what the page can do, for a connected AI tool (see mcp.server.ts): the run log,
 * a scan's preview, locations, screenshots, duplicate risk, exposure and places for addresses,
 * and the settings: projects and their scope rules, watches in config.json, the webhook and
 * reviewing changes. Each reuses the code behind the page's own buttons, with the same checks.
 *
 * What these send, and where, is said in each tool's description and in docs/ai.md. The
 * webhook's address is never handed back: only its masked form, as the page shows it.
 */
import { MAX_SHOT_URLS } from "@/lib/shots/shots";
import { programFromRules, tidyProgram } from "@/lib/scan/program";
import { SCAN_OFF, scanOff } from "@/lib/scan/switches";
import type { Engine } from "@/lib/scan/types";
import { readProjectState } from "@/lib/project/state";
import { programOf, setOf } from "@/lib/ai/tools.server";

const MAX_LOOKUPS = 50;

/** Watches set with LATTICE_WATCHES replace config.json's, so a change there would do nothing. */
function needConfigWatches() {
  if (process.env.LATTICE_WATCHES?.trim()) {
    throw new Error(
      "Lattice was started with LATTICE_WATCHES, which replaces the watches in config.json: change that instead.",
    );
  }
}

function needScanning() {
  if (scanOff()) throw new Error(SCAN_OFF);
}

/** A project's id on disk, from a program id; a watch is refused with why. */
async function projectId(program: string): Promise<{ id: string; name: string }> {
  const p = await programOf(program);
  if (p.kind !== "project") {
    throw new Error(
      `"${p.name}" is a watch. Scope rules belong to a project: make one with lattice_project_create.`,
    );
  }
  return { id: p.program.slice("project:".length), name: p.name };
}

// ---------------------------------------------------------------- scans and locations

/** Every scan Lattice has started, by hand, by a watch or by an AI tool, newest first. */
export async function runLog(args: { limit?: number }) {
  const { runHistory } = await import("@/lib/scan/runner.server");
  return (await runHistory()).slice(0, args.limit ?? 30);
}

/** The exact command a scan would run, and what the scope file says, without starting it. */
export async function preview(args: {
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
  needScanning();
  const { previewJob } = await import("@/lib/scan/runner.server");
  const { rate, header, ...rest } = args;
  const program = rate || header?.trim() ? { rate, header } : undefined;
  return previewJob({ ...rest, location: args.location ?? "local", program } as Parameters<
    typeof previewJob
  >[0]);
}

/** What a location can do: its system, which of nmap, BBOT and the built-in scanner it has. */
export async function locationDetail(args: { location: string; sshUser?: string }) {
  needScanning();
  const { detailFor } = await import("@/lib/scan/runner.server");
  return detailFor(args.location, args.sshUser, true);
}

/** Start a stopped WSL distro or VirtualBox VM so scans can run there. */
export async function startLocation(args: { location: string }) {
  needScanning();
  const { startLocationNow } = await import("@/lib/scan/runner.server");
  await startLocationNow(args.location);
  return { started: args.location, note: "Check it with lattice_location_detail." };
}

// ---------------------------------------------------------------- lookups

/** Shodan's InternetDB for public addresses: open ports, software, CVEs and tags. */
export async function exposure(args: { ips: string[] }) {
  const { isPublicIp } = await import("@/lib/scan/target");
  const { enrichIp } = await import("@/lib/enrich");
  const ips = [...new Set(args.ips.map((i) => i.trim()))].filter(isPublicIp).slice(0, 20);
  if (!ips.length) throw new Error("None of those is a public address; only those are looked up.");
  const out = [];
  for (const ip of ips) out.push((await enrichIp(ip)) ?? { ip, error: "No answer." });
  return out;
}

/** Where public addresses are: the city database on this computer, then ip-api.com. */
export async function locate(args: { ips: string[] }) {
  const { placeAddresses } = await import("@/lib/geo/city.server");
  return placeAddresses(args.ips.slice(0, 5000), true);
}

/** A fresh duplicate-risk lookup: crt.sh or Cert Spotter, the Internet Archive, InternetDB. */
export async function freshnessLookup(args: { names: { name: string; ips?: string[] }[] }) {
  const { checkFreshness } = await import("@/lib/graph/freshness.server");
  return checkFreshness(
    args.names
      .slice(0, MAX_LOOKUPS)
      .map((n) => ({ name: n.name.trim().toLowerCase(), ips: (n.ips ?? []).slice(0, 8) })),
  );
}

// ---------------------------------------------------------------- screenshots

export async function shotsTake(args: { urls: string[]; program?: string }) {
  needScanning();
  let pageRules: string | undefined;
  let rate: ReturnType<typeof tidyProgram>;
  if (args.program) {
    const set = await setOf(await programOf(args.program));
    if (set?.rules.trim()) {
      pageRules = set.rules;
      rate = tidyProgram(programFromRules(set.rules).program);
    }
  }
  const { takeShots } = await import("@/lib/shots/shots.server");
  const { reportText } = await import("@/lib/shots/shots");
  const report = await takeShots({
    urls: args.urls.slice(0, MAX_SHOT_URLS),
    program: rate,
    pageRules,
    by: "you",
  });
  return { summary: reportText(report), ...report };
}

/** Kept screenshots of pages, and the newest picture of each when asked (at most 4). */
export async function shotsRead(args: { urls: string[]; images?: boolean }) {
  const { shotImage, shotsFor } = await import("@/lib/shots/shots.server");
  const entries = await shotsFor(args.urls.slice(0, 200));
  if (!args.images) return entries;
  const content: unknown[] = [{ type: "text", text: JSON.stringify(entries) }];
  for (const e of entries.filter((x) => x.versions.length).slice(0, 4)) {
    const v = e.versions.at(-1)!;
    const src = await shotImage(e.url, v.at);
    if (!src) continue;
    content.push({ type: "text", text: `${e.url} as of ${v.at}:` });
    content.push({ type: "image", mimeType: "image/jpeg", data: src.split(",", 2)[1] });
  }
  return { mcpContent: content };
}

// ---------------------------------------------------------------- projects and scope

export async function projectCreate(args: { name: string; rules?: string }) {
  const { createProject, saveProjectState } = await import("@/lib/project/projects.server");
  const p = await createProject(args.name);
  if (args.rules?.trim()) {
    await saveProjectState(p.id, blankState(args.rules));
  }
  return { program: `project:${p.id}`, name: p.name };
}

const blankState = (rules: string) => ({
  kind: "lattice-project",
  version: 1,
  app: "",
  at: Date.now(),
  set: { labels: {}, scope: {}, rules, notes: {} },
  histories: {},
});

/**
 * Replace a project's scope rules (with its @rate and @header lines). Checked as the page
 * checks them: a line Lattice can't read is refused, so a mistyped exclusion never slips by.
 */
export async function scopeSet(args: { program: string; rules: string }) {
  const lines = programFromRules(args.rules);
  const { parseScopeFile } = await import("@/lib/scan/scopefile");
  const scope = parseScopeFile(lines.rest);
  const problems = [...scope.problems, ...lines.problems];
  if (problems.length) throw new Error(`Not saved: ${problems[0]}`);
  const { id, name } = await projectId(args.program);
  const { openProject, saveProjectState } = await import("@/lib/project/projects.server");
  const read = readProjectState((await openProject(id)).state);
  if (!read.ok) throw new Error(read.error);
  const state = read.state ?? blankState("");
  state.set.rules = args.rules;
  state.at = Date.now();
  await saveProjectState(id, state);
  return {
    saved: name,
    rules: scope.rules.length,
    program: tidyProgram(lines.program) ?? null,
    note: "If this project is open in the page, open it again there to see the new rules.",
  };
}

// ---------------------------------------------------------------- watches

type RawConfig = Record<string, unknown> & { watches?: unknown[] };

async function readConfigFile(): Promise<RawConfig> {
  const { configPath, readJson } = await import("@/lib/monitor/disk.server");
  const file = await readJson<RawConfig>(configPath());
  if (file.state === "unreadable") {
    throw new Error(`config.json can't be read (${file.error}), so it was left alone.`);
  }
  return file.state === "ok" && file.value && typeof file.value === "object" ? file.value : {};
}

const watchName = (w: unknown) =>
  w && typeof w === "object" ? String((w as { name?: unknown }).name ?? "") : "";

/** The watches as config.json holds them, and what Lattice made of them. Never the webhook. */
export async function watchConfig() {
  const raw = await readConfigFile();
  const { loadConfig } = await import("@/lib/monitor/watches.server");
  const cfg = await loadConfig();
  return {
    watches: Array.isArray(raw.watches) ? raw.watches : [],
    running: { folders: cfg.watches.length, scans: cfg.scans.length },
    problems: cfg.problems,
  };
}

/** Add a watch, or replace the one with the same name. Checked before anything is written. */
export async function watchSet(args: { watch: Record<string, unknown> }) {
  needConfigWatches();
  const { parseWatches } = await import("@/lib/monitor/config");
  const name = watchName(args.watch).trim();
  if (!name) throw new Error("Give the watch a name.");
  const parsed = parseWatches([args.watch]);
  if (parsed.problems.length) throw new Error(`Not saved: ${parsed.problems[0]}`);
  const raw = await readConfigFile();
  const list = Array.isArray(raw.watches) ? [...raw.watches] : [];
  const at = list.findIndex((w) => watchName(w).toLowerCase() === name.toLowerCase());
  if (at >= 0) list[at] = args.watch;
  else list.push(args.watch);
  const { configPath, writeJson } = await import("@/lib/monitor/disk.server");
  await writeJson(configPath(), { ...raw, watches: list });
  const { loadConfig } = await import("@/lib/monitor/watches.server");
  const cfg = await loadConfig();
  const live = cfg.scans.some((w) => w.name === name) || cfg.watches.some((w) => w.name === name);
  return {
    saved: name,
    replaced: at >= 0,
    running: live,
    problems: cfg.problems.filter((p) => p.includes(name)),
    note: live
      ? "Saved. The background monitor picks it up within a minute."
      : "Saved, but Lattice left it out: see problems.",
  };
}

export async function watchRemove(args: { name: string }) {
  needConfigWatches();
  const raw = await readConfigFile();
  const list = Array.isArray(raw.watches) ? raw.watches : [];
  const kept = list.filter((w) => watchName(w).toLowerCase() !== args.name.trim().toLowerCase());
  if (kept.length === list.length) throw new Error(`There is no watch called "${args.name}".`);
  const { configPath, writeJson } = await import("@/lib/monitor/disk.server");
  await writeJson(configPath(), { ...raw, watches: kept });
  return { removed: args.name, note: "Its runs and history stay in the data folder." };
}

/** Mark a watch's waiting changes reviewed (or waiting again). */
export async function markReviewed(args: { program: string; ids?: string[]; reviewed?: boolean }) {
  const p = await programOf(args.program);
  if (p.kind !== "watch") throw new Error("Only a watch has changes waiting for review.");
  const { reviewChanges } = await import("@/lib/monitor/watches.server");
  return reviewChanges(
    p.program.slice("watch:".length),
    args.ids?.length ? args.ids : "all",
    args.reviewed ?? true,
  );
}

// ---------------------------------------------------------------- webhook

export async function webhookSet(args: {
  url?: string;
  kind?: "auto" | "discord" | "ntfy" | "json";
  names?: boolean;
  digest?: boolean;
}) {
  const { setWebhook } = await import("@/lib/monitor/watches.server");
  return setWebhook({
    url: args.url,
    kind: args.kind ?? "auto",
    names: args.names ?? false,
    digest: args.digest ?? false,
  });
}

export async function webhookRemove() {
  const { clearWebhook } = await import("@/lib/monitor/watches.server");
  return clearWebhook();
}

export async function webhookTest() {
  const { testWebhook } = await import("@/lib/monitor/watches.server");
  return { result: await testWebhook() };
}

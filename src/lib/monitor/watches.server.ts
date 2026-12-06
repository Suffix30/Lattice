/**
 * Folder watches. A watch names a place (this PC or a WSL distro) and a folder laid out the
 * way BBOT writes scans: `<folder>/<scan name>/output.json`. Every tick the server lists the
 * folder, and any run that is new and whose closing SCAN event says FINISHED is read in
 * full, folded into the watch's inventory, and reported through the webhook if it changed
 * anything. An unfinished, aborted or failed run is never used.
 *
 * Watches and the webhook address come from the environment or a file the owner edits by
 * hand (`config.json` in the data folder). Nothing in the web app can write them.
 */
import { nextShipScan, type Rhythm } from "@/lib/monitor/rhythm";
import {
  appendLine,
  configPath,
  digestPath,
  outputPath,
  logEvent,
  pathFor,
  readJson,
  readLines,
  refreshBackup,
  writeJson,
} from "@/lib/monitor/disk.server";
import { own, put } from "@/lib/dict";
import { listRunFiles, probeRun, readWhole, type RunFile } from "@/lib/monitor/folder.server";
import {
  applyRun,
  emptyInventory,
  type Applied,
  isDomainWatch,
  isFinished,
  RunReader,
  tally,
  type Change,
  type Inventory,
  type RunFacts,
  type Tally,
} from "@/lib/monitor/inventory";
import { rank } from "@/lib/monitor/importance";
import { addToInbox, mark, ordered, unreadCount, type InboxItem } from "@/lib/monitor/inbox";
import {
  clearStored,
  readStored,
  saveStored,
  type StoredInput,
  type StoredWebhook,
} from "@/lib/monitor/webhookstore.server";
import {
  describeWebhook,
  digestSection,
  guessKind,
  maskUrl,
  sendDigest,
  sendWebhook,
  worthSending,
  type DigestSection,
  type RunNote,
  type WebhookConfig,
  type WebhookKind,
} from "@/lib/monitor/webhook";
import { bbotKeepLine } from "@/lib/graph/bbot";
import { eventsForRecords, modelFrom, type TimeRecord } from "@/lib/monitor/timeline";
import { readFile } from "node:fs/promises";
import { parseWatches, watchId, type FolderWatch, type ScanWatch } from "@/lib/monitor/config";
import type { ScanStatus } from "@/lib/monitor/scheduler.server";
import { checkScope } from "@/lib/scan/scopefile";
import { loadScope } from "@/lib/scan/scopefile.server";
import { parseTarget } from "@/lib/scan/target";

// ---------------------------------------------------------------- configuration

export type WatchDef = FolderWatch;

export type Config = {
  /** Folder watches. */
  watches: FolderWatch[];
  /** Scan watches: Lattice runs these scans itself. */
  scans: ScanWatch[];
  webhook: WebhookConfig | null;
  /** Where the webhook settings came from, so the page can say which one is in charge. */
  webhookSource: WebhookSource;
  /** Things in the settings that were left out, said plainly. */
  problems: string[];
};

/** `env`: an environment variable. `page`: set in the app. `file`: config.json, by hand. */
export type WebhookSource = {
  url: "env" | "page" | "file" | null;
  /** The webhook environment variables that are set, whatever they did. */
  env: string[];
};

const WEBHOOK_ENV = [
  "LATTICE_WEBHOOK_URL",
  "LATTICE_WEBHOOK_KIND",
  "LATTICE_WEBHOOK_NAMES",
  "LATTICE_WEBHOOK_DIGEST",
] as const;

const truthy = (v: string) => /^(1|true|yes|on)$/i.test(v.trim());

export { watchId };

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * The settings from the environment, the settings file and the webhook the page stored. For
 * the webhook, each setting is taken from the first of these that has it: the environment,
 * then what the page stored, then the settings file edited by hand.
 */
export function parseConfig(
  raw: unknown,
  env: Record<string, string | undefined>,
  stored: StoredWebhook | null = null,
): Config {
  const problems: string[] = [];
  const file = isObject(raw) ? raw : {};

  let list: unknown = file.watches;
  if (env.LATTICE_WATCHES?.trim()) {
    try {
      list = JSON.parse(env.LATTICE_WATCHES) as unknown;
    } catch {
      problems.push("LATTICE_WATCHES is not valid JSON, so it was ignored.");
    }
  }
  const parsed = parseWatches(list);
  problems.push(...parsed.problems);
  const watches = parsed.folders;
  const scans = parsed.scans;

  const hook = isObject(file.webhook) ? file.webhook : {};
  const envUrl = env.LATTICE_WEBHOOK_URL?.trim() ?? "";
  const fileUrl = typeof hook.url === "string" ? hook.url.trim() : "";
  // What the page stored belongs to the address it stored: an address from the environment
  // never picks up its names, kind or digest setting.
  const own = envUrl ? null : stored;
  const url = envUrl || own?.url || fileUrl;
  const source: WebhookSource = {
    url: !url ? null : envUrl ? "env" : own?.url ? "page" : "file",
    env: WEBHOOK_ENV.filter((n) => env[n]?.trim()),
  };
  let webhook: WebhookConfig | null = null;
  if (url) {
    let ok = false;
    try {
      const u = new URL(url);
      ok = u.protocol === "https:" || u.protocol === "http:";
    } catch {
      /* not an address */
    }
    if (!ok)
      problems.push("The webhook address is not a web address, so no messages will be sent.");
    else {
      const asked = (
        env.LATTICE_WEBHOOK_KIND?.trim() ||
        own?.kind ||
        (typeof hook.kind === "string" ? hook.kind : "")
      ).toLowerCase();
      const kind =
        asked === "discord" || asked === "ntfy" || asked === "json" ? asked : guessKind(url);
      const flag = (name: string, fromStore: boolean | undefined, fromFile: unknown) =>
        env[name]?.trim() ? truthy(env[name] ?? "") : (fromStore ?? fromFile === true);
      const names = flag("LATTICE_WEBHOOK_NAMES", own?.names, hook.names);
      const digest = flag("LATTICE_WEBHOOK_DIGEST", own?.digest, hook.digest);
      webhook = { url, kind, names, digest };
    }
  }
  return { watches, scans, webhook, webhookSource: source, problems };
}

export async function loadConfig(): Promise<Config> {
  let raw: unknown = null;
  const extra: string[] = [];
  const file = await readJson(configPath());
  if (file.state === "ok") {
    raw = file.value;
    void refreshBackup(configPath()).catch(() => undefined);
  } else if (file.state === "unreadable") {
    const backup = await readJson(`${configPath()}.bak`);
    if (backup.state === "ok") raw = backup.value;
    extra.push(
      backup.state === "ok"
        ? "config.json can't be read, so its backup copy is in use. The file was left alone."
        : "config.json can't be read, and there is no backup. The file was left alone.",
    );
  }
  const stored = await readStored();
  if (stored.state === "unreadable") {
    extra.push(
      `The webhook file can't be read (${stored.error}), so it was ignored. Set the webhook again to replace it.`,
    );
  }
  const cfg = parseConfig(raw, process.env, stored.state === "ok" ? stored.value : null);
  cfg.problems.unshift(...extra);
  // A scan watch on a public target must be wholly inside the scope file named at launch.
  const scope = cfg.scans.length ? await loadScope() : null;
  cfg.scans = cfg.scans.filter((w) => {
    for (const text of w.targets) {
      const parsed = parseTarget(text);
      const verdict = parsed.ok
        ? checkScope(parsed.target, w.engine, scope)
        : { ok: false as const, reason: parsed.error };
      if (!verdict.ok) {
        cfg.problems.push(`${w.name} was left out: ${verdict.reason}`);
        return false;
      }
    }
    return true;
  });
  return cfg;
}

// ---------------------------------------------------------------- what is kept per watch

type LastRun = {
  at: number;
  key: string;
  scan: string;
  hosts: number;
  ports: number;
  /** Findings, web origins and technology in scope. Missing on a run kept before release 4. */
  findings?: number;
  web?: number;
  tech?: number;
  tally: Tally;
  baseline: boolean;
  /** Already in the folder when the watch began, so not news. */
  quiet?: boolean;
};

/** Everything a watch remembers, in one file, so a run and its place in the list land together. */
type WatchFile = {
  v: 1;
  inv: Inventory;
  /** Run keys already used, so a run is never counted twice. */
  processed: Record<string, number>;
  /** Scan folder → size of the file when its run was used. */
  seen: Record<string, number>;
  /** Scan folders already finished when the watch began: history, not news. */
  backfill: string[];
  started: boolean;
  /** Messages not yet delivered. */
  outbox: RunNote[];
  /** Runs held for the daily digest instead of being sent one by one. */
  digest?: RunNote[];
  /** What the watch's runs raised, for review. Missing on a watch kept before release 4. */
  changes?: InboxItem[];
  last?: LastRun;
};

/** Most runs held for one digest. */
const MAX_DIGEST_NOTES = 500;

export type RunRecord = {
  key: string;
  dir: string;
  scan: string;
  subject: string;
  at: number;
  events: number;
  hosts: number;
  ports: number;
  /** In scope in this run. Missing on a run kept before findings, web origins and technology. */
  findings?: number;
  web?: number;
  tech?: number;
  /** The first run of a watch: recorded as what already exists, not as news. */
  baseline: boolean;
  /** Read from a run that was already in the folder when the watch began. */
  quiet: boolean;
  seed?: boolean;
  tally: Tally;
  changes: Change[];
  /** Changes beyond the ones listed. */
  more: number;
};

export type WatchView = {
  id: string;
  name: string;
  location: string;
  folder: string;
  state: "waiting" | "ok" | "error";
  error?: string;
  checkedAt?: number;
  runs: number;
  hosts: number;
  ports: number;
  pending: number;
  /** Changes not yet marked reviewed. */
  unread: number;
  last?: LastRun;
};

/** A scan watch as the Watches panel shows it: its state, last outcome and next run. */
export type ScanWatchView = {
  id: string;
  name: string;
  location: string;
  engine: ScanWatch["engine"];
  targets: string[];
  everyMs: number;
  status: ScanStatus;
  /** Complete runs in its history, and what the latest one found. */
  runs: number;
  hosts: number;
  ports: number;
  pending: number;
  unread: number;
  /** Quiet hours as written, when the watch has them. */
  quiet?: string;
  /** How many addresses and ranges nmap leaves out. */
  excluded?: number;
};

/** The webhook as the page sees it: never the address itself, only a masked form. */
export type WebhookView = {
  /** Messages are being sent (some address is in use). */
  active: boolean;
  /** The address in use, masked: scheme and host, then dots. */
  masked: string | null;
  /** Where the address in use came from. */
  source: WebhookSource["url"];
  kind: WebhookKind;
  names: boolean;
  digest: boolean;
  /** Something is stored from the page (masked), whether or not it is the one in use. */
  stored: string | null;
  /** Webhook environment variables that are set. They win over what is set here. */
  env: string[];
};

export type MonitorView = {
  ticking: boolean;
  webhook: WebhookView;
  /** Changes not yet marked reviewed, over every watch. */
  unread: number;
  problems: string[];
  watches: WatchView[];
  scans: ScanWatchView[];
};

type Status = {
  state: WatchView["state"];
  error?: string;
  checkedAt?: number;
  loggedError?: string;
};

type Live = {
  config: Config;
  files: Map<string, WatchFile>;
  status: Map<string, Status>;
  /** Files seen unfinished at this size: not read again until they grow. */
  unfinished: Map<string, number>;
  locks: Map<string, Promise<unknown>>;
  /** Watches whose latest state is in memory but did not reach the disk. */
  unsaved: Set<string>;
  configLoaded: boolean;
  webhookError?: string;
};

const g = globalThis as { __latticeWatches?: Live };
const live = (): Live =>
  (g.__latticeWatches ??= {
    config: {
      watches: [],
      scans: [],
      webhook: null,
      webhookSource: { url: null, env: [] },
      problems: [],
    },
    files: new Map(),
    status: new Map(),
    unfinished: new Map(),
    locks: new Map(),
    unsaved: new Set(),
    configLoaded: false,
  });

const MAX_READS_PER_TICK = 8;
const MAX_LISTED_CHANGES = 300;
const MAX_NEW_NAMES = 200;
const MAX_ATTEMPTS = 8;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Run `job` for one watch after any other job on it (a tick, a seed) has finished. */
function withLock<T>(id: string, job: () => Promise<T>): Promise<T> {
  const l = live();
  const run = (l.locks.get(id) ?? Promise.resolve()).then(job, job);
  l.locks.set(
    id,
    run.catch(() => undefined),
  );
  return run;
}

async function loadFile(id: string): Promise<WatchFile> {
  const l = live();
  const cached = l.files.get(id);
  if (cached) return cached;
  const read = await readJson<WatchFile>(pathFor("inventory", id));
  let file: WatchFile;
  if (read.state === "missing") {
    file = {
      v: 1,
      inv: emptyInventory(),
      processed: {},
      seen: {},
      backfill: [],
      started: false,
      outbox: [],
    };
  } else if (
    read.state === "ok" &&
    isObject(read.value) &&
    read.value.v === 1 &&
    isObject(read.value.inv)
  ) {
    file = read.value;
  } else {
    throw new Error("This watch's saved history can't be read. Lattice left it alone.");
  }
  l.files.set(id, file);
  return file;
}

const saveFile = (id: string, file: WatchFile) => writeJson(pathFor("inventory", id), file);

// ---------------------------------------------------------------- one watch, one tick

async function readFacts(w: WatchDef, rf: RunFile): Promise<RunFacts> {
  const reader = new RunReader();
  await readWhole(w.location, rf, (text) => reader.push(text));
  return reader.finish();
}

function recordFor(
  rf: { dir: string },
  facts: RunFacts,
  key: string,
  at: number,
  applied: Applied,
  flags: { baseline: boolean; quiet: boolean; seed?: boolean },
): RunRecord {
  return {
    key,
    dir: rf.dir,
    scan: facts.scan.name ?? "",
    subject: facts.scan.seeds.join(", "),
    at,
    events: facts.events,
    hosts: applied.hosts,
    ports: applied.ports,
    findings: applied.findings,
    web: applied.web,
    tech: applied.tech,
    ...flags,
    tally: tally(applied.changes),
    changes: applied.changes.slice(0, MAX_LISTED_CHANGES),
    more: Math.max(0, applied.changes.length - MAX_LISTED_CHANGES),
  };
}

/** Add a run to the file's records. Returns what to keep in the history and to announce. */
function takeRun(
  w: { name: string },
  file: WatchFile,
  rf: { dir: string; size: number },
  facts: RunFacts,
  key: string,
  at: number,
  flags: { quiet: boolean; seed?: boolean },
  webhook: WebhookConfig | null,
): RunRecord {
  const baseline = file.inv.seq === 0 && !flags.quiet && !flags.seed;
  const applied = applyRun(file.inv, facts, {
    at,
    quiet: flags.quiet || baseline || Boolean(flags.seed),
  });
  // Most important first, so the list a run keeps and the names a message carries lead with
  // what is worth acting on.
  applied.changes = rank(applied.changes);
  const record = recordFor(rf, facts, key, at, applied, {
    baseline: baseline || Boolean(flags.seed),
    quiet: flags.quiet,
    seed: flags.seed,
  });
  // Keys come from scan files: a scan id or folder named `__proto__` is still just a key.
  put(file.processed, key, at);
  if (rf.dir) put(file.seen, rf.dir, rf.size);
  file.last = {
    at,
    key,
    scan: record.scan,
    hosts: applied.hosts,
    ports: applied.ports,
    findings: applied.findings,
    web: applied.web,
    tech: applied.tech,
    tally: record.tally,
    baseline: record.baseline,
    quiet: record.quiet,
  };
  file.changes = addToInbox(file.changes ?? [], { seq: file.inv.seq, key, at }, applied.changes);
  if (webhook && !flags.quiet && !flags.seed) {
    const note: RunNote = {
      watch: w.name,
      subject: record.subject,
      scan: record.scan,
      at,
      baseline,
      hosts: applied.hosts,
      ports: applied.ports,
      tally: record.tally,
      newNames: applied.changes
        .filter((c) => c.type === "new" && c.kind === "host")
        .slice(0, MAX_NEW_NAMES)
        .map((c) => c.label),
      items: applied.changes
        .filter((c) => c.type === "new")
        .slice(0, MAX_NEW_NAMES)
        .map(({ type, kind, label, severity }) => ({
          type,
          kind,
          label,
          ...(severity ? { severity } : {}),
        })),
    };
    if (worthSending(note)) {
      // With the daily digest on, runs are held and sent together instead of one by one.
      if (webhook.digest) file.digest = [...(file.digest ?? []), note].slice(-MAX_DIGEST_NOTES);
      else file.outbox.push(note);
    }
  }
  return record;
}

async function flushOutbox(
  w: { id: string; name: string },
  file: WatchFile,
  webhook: WebhookConfig | null,
): Promise<void> {
  const l = live();
  if (!webhook || !file.outbox.length) {
    if (webhook) l.webhookError = undefined;
    return;
  }
  let changed = false;
  while (file.outbox.length) {
    const note = file.outbox[0];
    try {
      await sendWebhook(note, webhook);
      file.outbox.shift();
      l.webhookError = undefined;
      changed = true;
    } catch (e) {
      note.attempts = (note.attempts ?? 0) + 1;
      l.webhookError = message(e);
      changed = true;
      if (note.attempts >= MAX_ATTEMPTS) {
        file.outbox.shift();
        await logEvent({ watch: w.name, event: "alert-dropped", message: message(e) });
        continue;
      }
      break;
    }
  }
  if (changed) {
    try {
      await saveFile(w.id, file);
    } catch (e) {
      await logEvent({ watch: w.name, event: "save-failed", message: message(e) });
    }
  }
}

// ---------------------------------------------------------------- the daily digest

/** A day, unless LATTICE_DIGEST_MINUTES says otherwise (to try it out). */
function digestEveryMs(): number {
  const minutes = Number(process.env.LATTICE_DIGEST_MINUTES);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 1440) * 60_000;
}

/**
 * Send the runs held for the digest as one message, when it is due: a day after the last
 * digest (or after the oldest held run, if none has gone yet). With the digest switched off
 * whatever is still held goes at once, as one message. Held runs are only dropped once the
 * message has been accepted.
 */
async function flushDigest(config: Config): Promise<void> {
  const webhook = config.webhook;
  if (!webhook) return;
  const l = live();
  const groups: Array<{ w: { id: string; name: string }; file: WatchFile; notes: RunNote[] }> = [];
  for (const w of [...config.watches, ...config.scans]) {
    const file = await loadFile(w.id).catch(() => undefined);
    if (file?.digest?.length) groups.push({ w, file, notes: file.digest.slice() });
  }
  if (!groups.length) return;

  const state = await readJson<{ lastSent?: unknown }>(digestPath());
  const last =
    state.state === "ok" && typeof state.value?.lastSent === "number"
      ? state.value.lastSent
      : undefined;
  const oldest = Math.min(...groups.flatMap((g) => g.notes.map((n) => n.at)));
  if (webhook.digest && Date.now() < (last ?? oldest) + digestEveryMs()) return;

  const sections = groups
    .map((g) => digestSection(g.w.name, g.notes))
    .filter((x): x is DigestSection => x !== null);
  if (sections.length) {
    try {
      await sendDigest(sections, webhook);
      l.webhookError = undefined;
    } catch (e) {
      l.webhookError = message(e);
      return;
    }
  }
  for (const g of groups) {
    await withLock(g.w.id, async () => {
      g.file.digest = (g.file.digest ?? []).slice(g.notes.length);
      await saveFile(g.w.id, g.file).catch((e) =>
        logEvent({ watch: g.w.name, event: "save-failed", message: message(e) }),
      );
    });
  }
  await writeJson(digestPath(), { lastSent: Date.now() }).catch((e) =>
    logEvent({ event: "save-failed", message: message(e) }),
  );
}

function fail(w: WatchDef, st: Status, e: unknown): void {
  st.state = "error";
  st.error = message(e);
  if (st.loggedError !== st.error) {
    st.loggedError = st.error;
    void logEvent({ watch: w.name, event: "error", message: st.error });
  }
}

async function pollWatch(w: WatchDef, webhook: WebhookConfig | null): Promise<void> {
  const l = live();
  const st = l.status.get(w.id) ?? { state: "waiting" as const };
  l.status.set(w.id, st);
  st.checkedAt = Date.now();

  let file: WatchFile;
  try {
    file = await loadFile(w.id);
  } catch (e) {
    fail(w, st, e);
    return;
  }

  let found: RunFile[];
  try {
    found = await listRunFiles(w.location, w.folder);
  } catch (e) {
    fail(w, st, e);
    await flushOutbox(w, file, webhook);
    return;
  }
  found.sort((a, b) => a.mtime - b.mtime || a.dir.localeCompare(b.dir));

  const firstLook = !file.started;
  const backfill = new Set(file.backfill);
  let dirty = firstLook || l.unsaved.has(w.id);
  let reads = 0;
  const records: RunRecord[] = [];
  let problem: unknown;

  for (const rf of found) {
    if (own(file.seen, rf.dir) === rf.size) continue;
    const memory = `${w.id}|${rf.dir}`;
    if (l.unfinished.get(memory) === rf.size) continue;

    let probe: { status?: string; id?: string };
    try {
      probe = await probeRun(w.location, rf);
    } catch (e) {
      problem = e;
      continue;
    }
    if (probe.status !== "FINISHED") {
      l.unfinished.set(memory, rf.size);
      continue;
    }
    if (probe.id && own(file.processed, probe.id)) {
      put(file.seen, rf.dir, rf.size);
      dirty = true;
      continue;
    }
    // What is already in the folder when a watch begins is history, not news.
    if (firstLook) backfill.add(rf.dir);
    if (reads >= MAX_READS_PER_TICK) continue;
    reads += 1;

    let facts: RunFacts;
    try {
      facts = await readFacts(w, rf);
    } catch (e) {
      problem = e;
      continue;
    }
    if (!isFinished(facts.scan)) {
      l.unfinished.set(memory, rf.size);
      continue;
    }
    const key = facts.scan.id || `${rf.dir}@${rf.size}`;
    if (own(file.processed, key)) {
      put(file.seen, rf.dir, rf.size);
      dirty = true;
      continue;
    }
    const at = facts.scan.at ?? rf.mtime;
    records.push(takeRun(w, file, rf, facts, key, at, { quiet: backfill.has(rf.dir) }, webhook));
    dirty = true;
  }

  file.started = true;
  file.backfill = [...backfill].slice(-5000);

  let saved = true;
  if (dirty) {
    try {
      await saveFile(w.id, file);
      l.unsaved.delete(w.id);
    } catch (e) {
      saved = false;
      l.unsaved.add(w.id);
      problem = e;
    }
  }
  for (const record of records) {
    await appendLine(pathFor("runs", w.id), record).catch((e) =>
      logEvent({ watch: w.name, event: "history-failed", message: message(e) }),
    );
  }
  // A message goes out only once the run that caused it is safely on disk.
  if (saved) await flushOutbox(w, file, webhook);

  if (problem) fail(w, st, problem);
  else {
    st.state = "ok";
    st.error = undefined;
    st.loggedError = undefined;
  }
}

/** The settings as the last tick read them. */
export function currentConfig(): Config {
  return live().config;
}

/** One pass over every watch. Never throws. */
export async function runWatches(): Promise<void> {
  const l = live();
  const config = await loadConfig();
  l.config = config;
  l.configLoaded = true;
  const ids = new Set(config.watches.map((w) => w.id));
  for (const id of [...l.status.keys()]) if (!ids.has(id)) l.status.delete(id);
  for (const w of config.watches) {
    try {
      await withLock(w.id, () => pollWatch(w, config.webhook));
    } catch (e) {
      const st = l.status.get(w.id) ?? { state: "waiting" as const };
      l.status.set(w.id, st);
      fail(w, st, e);
    }
  }
  try {
    await flushDigest(config);
  } catch (e) {
    await logEvent({ event: "digest-failed", message: message(e) });
  }
}

// ---------------------------------------------------------------- what the app reads

export async function monitorView(ticking: boolean): Promise<MonitorView> {
  const l = live();
  await ensureConfig();
  const config = l.config;
  const watches: WatchView[] = [];
  for (const w of config.watches) {
    const st = l.status.get(w.id);
    let file = l.files.get(w.id);
    if (!file) file = await loadFile(w.id).catch(() => undefined);
    watches.push({
      id: w.id,
      name: w.name,
      location: w.location,
      folder: w.folder,
      state: st?.state ?? "waiting",
      error: st?.error,
      checkedAt: st?.checkedAt,
      runs: file ? Object.keys(file.processed).length : 0,
      hosts: file?.last?.hosts ?? 0,
      ports: file?.last?.ports ?? 0,
      pending: file?.outbox.length ?? 0,
      unread: unreadCount(file?.changes),
      last: file?.last,
    });
  }
  const scans: ScanWatchView[] = [];
  if (config.scans.length) {
    const { scanStatus } = await import("@/lib/monitor/scheduler.server");
    for (const w of config.scans) {
      let file = l.files.get(w.id);
      if (!file) file = await loadFile(w.id).catch(() => undefined);
      scans.push({
        id: w.id,
        name: w.name,
        location: w.location,
        engine: w.engine,
        targets: w.targets,
        everyMs: w.everyMs,
        status: await scanStatus(w),
        runs: file ? Object.keys(file.processed).length : 0,
        hosts: file?.last?.hosts ?? 0,
        ports: file?.last?.ports ?? 0,
        pending: file?.outbox.length ?? 0,
        unread: unreadCount(file?.changes),
        quiet: w.quietText,
        excluded: w.exclude.length || undefined,
      });
    }
  }
  const problems = [...config.problems];
  if (l.webhookError) problems.push(`The last webhook message failed: ${l.webhookError}`);
  return {
    ticking,
    webhook: await webhookView(config),
    unread: [...watches, ...scans].reduce((n, w) => n + w.unread, 0),
    problems,
    watches,
    scans,
  };
}

async function webhookView(config: Config): Promise<WebhookView> {
  const hook = config.webhook;
  const stored = await readStored();
  const mine = stored.state === "ok" ? stored.value : null;
  return {
    active: Boolean(hook),
    masked: hook ? maskUrl(hook.url) : null,
    source: config.webhookSource.url,
    // The settings in force when something is sending; what is stored otherwise, so the form
    // shows what a save would keep.
    kind: hook?.kind ?? mine?.kind ?? (mine ? guessKind(mine.url) : "json"),
    names: hook ? hook.names : (mine?.names ?? false),
    digest: hook ? Boolean(hook.digest) : (mine?.digest ?? false),
    stored: mine ? maskUrl(mine.url) : null,
    env: config.webhookSource.env,
  };
}

/** The settings, read once if no tick has read them yet (a page can ask before the first tick). */
async function ensureConfig(): Promise<void> {
  const l = live();
  if (l.configLoaded) return;
  l.config = await loadConfig();
  l.configLoaded = true;
}

function known(id: string): FolderWatch | ScanWatch {
  const c = live().config;
  const w = c.watches.find((x) => x.id === id) ?? c.scans.find((x) => x.id === id);
  if (!w) throw new Error("That watch isn't in the settings any more.");
  return w;
}

function knownFolder(id: string): FolderWatch {
  const w = known(id);
  if (w.kind !== "files") throw new Error("Only a folder watch can do that.");
  return w;
}

// ---------------------------------------------------------------- scan watches

/**
 * Fold a scan watch's complete run into its inventory, exactly as a folder watch's run is:
 * the same records, the same history line, the same alert rules and messages.
 */
export async function recordWatchRun(
  w: ScanWatch,
  facts: RunFacts,
  run: { key: string; file: string; size: number; at: number },
): Promise<{ hosts: number; ports: number }> {
  await ensureConfig();
  const webhook = live().config.webhook;
  return withLock(w.id, async () => {
    const file = await loadFile(w.id);
    if (own(file.processed, run.key)) {
      return { hosts: file.last?.hosts ?? 0, ports: file.last?.ports ?? 0 };
    }
    const record = takeRun(
      w,
      file,
      { dir: run.file, size: run.size },
      facts,
      run.key,
      run.at,
      { quiet: false },
      webhook,
    );
    file.started = true;
    await saveFile(w.id, file);
    await appendLine(pathFor("runs", w.id), record).catch((e) =>
      logEvent({ watch: w.name, event: "history-failed", message: message(e) }),
    );
    await flushOutbox(w, file, webhook);
    return { hosts: record.hosts, ports: record.ports };
  });
}

/** Send a plain notice about a watch (such as repeated failures) through the webhook. */
export async function sendNotice(w: ScanWatch, text: string): Promise<void> {
  await ensureConfig();
  const webhook = live().config.webhook;
  if (!webhook) return;
  await withLock(w.id, async () => {
    const file = await loadFile(w.id);
    file.outbox.push({
      watch: w.name,
      subject: w.targets.join(", "),
      scan: "",
      at: Date.now(),
      baseline: false,
      hosts: 0,
      ports: 0,
      tally: tally([]),
      newNames: [],
      notice: text,
    });
    await saveFile(w.id, file);
    await flushOutbox(w, file, webhook);
  });
}

/** A scan watch's kept output for one run. */
async function scanRunText(w: ScanWatch, dir: string): Promise<string> {
  if (!/^[a-f0-9]{16}\.(ndjson|xml)$/.test(dir)) throw new Error("That run has no output kept.");
  const ext = dir.endsWith(".xml") ? "xml" : "ndjson";
  try {
    return await readFile(outputPath(w.id, dir.slice(0, 16), ext), "utf8");
  } catch {
    throw new Error("That run's output is no longer kept (Lattice keeps the latest 30).");
  }
}

/** A watch's runs, newest first. */
export async function watchRuns(id: string, limit = 100): Promise<RunRecord[]> {
  await ensureConfig();
  known(id);
  const all = await readLines<RunRecord>(pathFor("runs", id));
  return all
    .filter((r) => r && typeof r.key === "string")
    .reverse()
    .slice(0, limit);
}

export type RhythmView = {
  rhythm: Rhythm;
  /** A scan watch with `rhythm` on: it also runs just after the usual time. */
  follows: boolean;
  /** When the next scan just after the usual time would be, if there is a rhythm. */
  nextShip: number | null;
};

/** When the watch's target usually changes, learned from its runs (rhythm.ts). */
export async function watchRhythmView(id: string): Promise<RhythmView> {
  await ensureConfig();
  const w = known(id);
  const { watchRhythm } = await import("@/lib/monitor/rhythm.server");
  const rhythm = await watchRhythm(id);
  return {
    rhythm,
    follows: w.kind === "scan" && w.rhythm,
    nextShip: nextShipScan(rhythm, Date.now()),
  };
}

/** One line of a scan watch's run log: a scan that ended, and how. */
export type LogEntry = {
  runId: string;
  outcome: string;
  startedAt: number;
  endedAt: number;
  reason?: string;
  hosts?: number;
  ports?: number;
  /** What the screenshots after this run came to, when the watch takes them. */
  shots?: string;
};

const OUTCOMES = new Set([
  "complete",
  "empty",
  "timed-out",
  "interrupted",
  "preempted",
  "failed",
  "skipped",
]);

/**
 * Every run a scan watch has ended, newest first: when, how it ended and why, what it found.
 * Read from the watch's attempts file (the newest few days; older ones are rotated out).
 */
export async function watchRunLog(id: string, limit = 100): Promise<LogEntry[]> {
  await ensureConfig();
  if (known(id).kind !== "scan") throw new Error("Only a scan watch has a run log.");
  const all = await readLines<Record<string, unknown>>(pathFor("attempts", id));
  const out: LogEntry[] = [];
  const shots = new Map<string, string>();
  for (const e of all)
    if (e?.event === "shots" && typeof e.runId === "string" && typeof e.text === "string")
      shots.set(e.runId, e.text.slice(0, 300));
  for (const e of all) {
    if (!e || e.event !== "end" || typeof e.outcome !== "string" || !OUTCOMES.has(e.outcome))
      continue;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    out.push({
      runId: typeof e.runId === "string" ? e.runId.slice(0, 40) : "",
      outcome: e.outcome,
      startedAt: num(e.startedAt) ?? num(e.at) ?? 0,
      endedAt: num(e.endedAt) ?? num(e.at) ?? 0,
      reason: typeof e.reason === "string" ? e.reason.slice(0, 300) : undefined,
      hosts: num(e.hosts),
      ports: num(e.ports),
      shots: typeof e.runId === "string" ? shots.get(e.runId) : undefined,
    });
  }
  return out.reverse().slice(0, limit);
}

export type RunText = { text: string; truncated: boolean };

/** A run's events as BBOT wrote them (minus what Lattice never draws), to draw on the map. */
export async function runText(id: string, key: string, maxChars = 32_000_000): Promise<RunText> {
  await ensureConfig();
  const w = known(id);
  const record = (await readLines<RunRecord>(pathFor("runs", id))).find((r) => r.key === key);
  if (!record) throw new Error("That run isn't in this watch's history.");
  const out: string[] = [];
  let size = 0;
  let truncated = false;
  let rest = "";
  const take = (chunk: string) => {
    if (truncated) return;
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line) continue;
      const scanLine = /^\{\s*"type"\s*:\s*"SCAN"/i.test(line);
      const kept = scanLine ? line : bbotKeepLine(line);
      if (kept === null) continue;
      if (size + kept.length + 1 > maxChars) {
        truncated = true;
        return;
      }
      out.push(kept);
      size += kept.length + 1;
    }
  };
  if (w.kind === "scan") {
    const text = await scanRunText(w, record.dir);
    // nmap's XML is drawn as it is; BBOT-style events are filtered like a folder's.
    if (record.dir.endsWith(".xml")) {
      return text.length > maxChars ? { text: "", truncated: true } : { text, truncated: false };
    }
    take(text.endsWith("\n") ? text : `${text}\n`);
    return { text: out.join("\n") + "\n", truncated };
  }
  const rf = (await listRunFiles(w.location, w.folder)).find((f) => f.dir === record.dir);
  if (!rf) throw new Error("That run's folder is no longer in the watched folder.");
  await readWhole(w.location, rf, take);
  return { text: out.join("\n") + "\n", truncated };
}

/**
 * Start a watch's history from a scan that already exists, so the next new run has
 * something to be compared with. Only a watch with no history can be seeded.
 */
export async function seedWatch(
  id: string,
  path: string,
): Promise<{ hosts: number; ports: number }> {
  await ensureConfig();
  const w = knownFolder(id);
  return withLock(id, async () => {
    const file = await loadFile(id);
    if (file.inv.seq > 0) throw new Error("This watch already has history, so it can't be seeded.");
    const clean = path.trim().replace(/^["']|["']$/g, "");
    if (!/\.json$/i.test(clean)) throw new Error("Pick a BBOT output.json.");
    const rf: RunFile = { dir: "", path: clean, size: 0, mtime: Date.now() };
    const facts = await readFacts(w, rf);
    if (!isFinished(facts.scan)) {
      throw new Error("That scan didn't finish, so it can't be used as a starting point.");
    }
    const key = facts.scan.id || `seed@${Date.now()}`;
    const record = takeRun(
      w,
      file,
      rf,
      facts,
      key,
      facts.scan.at ?? Date.now(),
      { quiet: true, seed: true },
      null,
    );
    await saveFile(id, file);
    await appendLine(pathFor("runs", id), record);
    return { hosts: record.hosts, ports: record.ports };
  });
}

// ---------------------------------------------------------------- the time slider

/** The slider shows at most this many of a watch's latest runs. */
const MAX_TIMELINE_RUNS = 366;

export type WatchTimeline = {
  /** The shown runs, oldest first: their keys and times. */
  runKeys: string[];
  runs: number[];
  records: Record<string, TimeRecord>;
  /** The latest run's events plus those of hosts it no longer has: the full set, to lay out once. */
  text: string;
  truncated: boolean;
  /** The watch is on domains, so addresses are not counted or ringed. */
  namesOnly: boolean;
};

/**
 * What the time slider needs for a watch: when each run happened, when each host and port
 * was first seen and when it was gone, and the events to draw the whole history at once.
 * Null when the watch has fewer than two runs.
 */
export async function watchTimeline(id: string): Promise<WatchTimeline | null> {
  await ensureConfig();
  known(id);
  const file = await loadFile(id);
  const log = (await readLines<RunRecord>(pathFor("runs", id)))
    .filter((r) => r && typeof r.key === "string" && Number.isFinite(r.at))
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_TIMELINE_RUNS);
  if (log.length < 2) return null;
  const latest = log[log.length - 1];

  // The latest run is drawn as it is, with its web servers and findings; hosts it no longer
  // has are added from the inventory so they can be ghosted. If the run's folder has gone,
  // everything comes from the inventory.
  let text = "";
  let truncated = false;
  let absent = (r: { misses: number }) => r.misses > 0;
  if (latest.dir.endsWith(".xml")) {
    // An nmap watch's run is XML: everything comes from the inventory, as BBOT-style events.
    absent = () => true;
  } else {
    try {
      const res = await runText(id, latest.key);
      text = res.text;
      truncated = res.truncated;
    } catch {
      absent = () => true;
    }
  }
  text += eventsForRecords(file.inv, absent);

  const runs = log.map((r) => r.at);
  return {
    runKeys: log.map((r) => r.key),
    runs,
    records: modelFrom(file.inv, runs),
    text,
    truncated,
    namesOnly: isDomainWatch(latest.subject.split(", ").filter(Boolean)),
  };
}

// ---------------------------------------------------------------- changes worth acting on

/** The most changes the page is sent for one watch. */
const MAX_SHOWN_CHANGES = 300;

/** A watch's changes: unread first, most important first, then what was reviewed. */
export async function watchChanges(id: string): Promise<InboxItem[]> {
  await ensureConfig();
  known(id);
  const file = await loadFile(id);
  return ordered(file.changes ?? []).slice(0, MAX_SHOWN_CHANGES);
}

/**
 * Mark some of a watch's changes reviewed (or unread again), or all of them. Returns how
 * many changed and how many the watch has left unread.
 */
export async function reviewChanges(
  id: string,
  which: string[] | "all",
  reviewed: boolean,
): Promise<{ changed: number; unread: number }> {
  await ensureConfig();
  known(id);
  return withLock(id, async () => {
    const file = await loadFile(id);
    const items = file.changes ?? [];
    const changed = mark(items, which, reviewed, Date.now());
    if (changed) {
      file.changes = items;
      await saveFile(id, file);
    }
    return { changed, unread: unreadCount(items) };
  });
}

// ---------------------------------------------------------------- the webhook, from the page

/** Read the settings again now, so a change made in the app is in force before the next tick. */
async function reloadConfig(): Promise<Config> {
  const l = live();
  l.config = await loadConfig();
  l.configLoaded = true;
  return l.config;
}

/** Store the webhook settings the page sent. The address is checked, and kept apart. */
export async function setWebhook(input: StoredInput): Promise<WebhookView> {
  await saveStored(input);
  return webhookView(await reloadConfig());
}

/** Forget what the page stored. An address from the environment or config.json stays in force. */
export async function clearWebhook(): Promise<WebhookView> {
  await clearStored();
  return webhookView(await reloadConfig());
}

/** Send one test message to the webhook in force. Says where it went, never the address. */
export async function testWebhook(): Promise<string> {
  const hook = (await reloadConfig()).webhook;
  if (!hook) throw new Error("No webhook is set, so there is nowhere to send a test.");
  await sendWebhook(
    {
      watch: "Lattice",
      subject: "",
      scan: "",
      at: Date.now(),
      baseline: false,
      hosts: 0,
      ports: 0,
      tally: tally([]),
      newNames: [],
      notice: "This is a test message. Alerts from your watches will arrive here.",
    },
    hook,
  );
  return `Sent a test message to ${describeWebhook(hook)}.`;
}

/** Changes not yet marked reviewed, over every watch (the badge on the Changes icon). */
export async function totalUnread(): Promise<number> {
  await ensureConfig();
  let n = 0;
  for (const w of [...live().config.watches, ...live().config.scans]) {
    const file = await loadFile(w.id).catch(() => undefined);
    n += unreadCount(file?.changes);
  }
  return n;
}

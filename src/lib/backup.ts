/**
 * What Lattice keeps in this browser, how much room it takes, and one file that holds all of
 * it to keep elsewhere and put back: sets with their names, scope marks, scope rules, statuses
 * and notes; every scan history; the runs waiting for review; saved searches.
 *
 * Left out on purpose: the launch key (a secret for this computer), the path last followed,
 * VM login names and the layout of the panels.
 */
import { dict, ownDict } from "@/lib/dict";
import { VERSION } from "@/lib/diagnostics";
import { loadLabels, saveLabels, type Labels } from "@/lib/graph/labels";
import { isNote, loadNotes, saveNotes, type Notes } from "@/lib/graph/notes";
import { loadScope, saveScope, type ScopeMap } from "@/lib/graph/scope";
import { loadRules, saveRules } from "@/lib/graph/scoperules";
import {
  cleanSetName,
  clearSet,
  DEFAULT_SET,
  loadSets,
  saveSets,
  storageKey,
  type SetList,
} from "@/lib/graph/sets";
import { loadPending, replacePending, type PendingRun } from "@/lib/monitor/review";
import type { Snapshot } from "@/lib/monitor/snapshot";
import { allSnapshots, replaceSnapshots } from "@/lib/monitor/store";
import { isRecord, isString, isStringList, readJson, storedLength, writeJson } from "@/lib/storage";

export const BACKUP_KIND = "lattice-backup";
const BACKUP_VERSION = 1;
/** Bigger than anything a browser can store for one page; a file over this is not a backup. */
export const BACKUP_MAX_CHARS = 64_000_000;

const QUERIES_KEY = "lattice.queries";
const SNAPSHOTS_KEY = "lattice.snapshots.v2";
const REVIEW_KEY = "lattice.review.v1";

export type SetData = { labels: Labels; scope: ScopeMap; rules: string; notes: Notes };

export type Backup = {
  kind: typeof BACKUP_KIND;
  version: number;
  /** The Lattice version that wrote it. */
  app: string;
  at: number;
  sets: SetList;
  data: Record<string, SetData>;
  histories: Record<string, Snapshot[]>;
  review: PendingRun[];
  queries: string[];
};

/** Everything kept in this browser, as one backup. */
export function makeBackup(now = Date.now()): Backup {
  const sets = loadSets();
  const data = dict<SetData>();
  for (const name of sets.names) {
    data[name] = {
      labels: loadLabels(name),
      scope: loadScope(name),
      rules: loadRules(name),
      notes: loadNotes(name),
    };
  }
  return {
    kind: BACKUP_KIND,
    version: BACKUP_VERSION,
    app: VERSION,
    at: now,
    sets,
    data,
    histories: allSnapshots(),
    review: loadPending(),
    queries: readJson(QUERIES_KEY, isStringList, []),
  };
}

export function backupFileName(now = new Date()): string {
  const d = now.toISOString().slice(0, 10);
  return `lattice-backup-${d}.json`;
}

export type BackupCounts = {
  sets: number;
  names: number;
  marks: number;
  rules: number;
  notes: number;
  histories: number;
  runs: number;
  review: number;
  queries: number;
};

export function backupCounts(b: Backup): BackupCounts {
  const sets = Object.values(b.data);
  const sum = (f: (d: SetData) => number) => sets.reduce((n, d) => n + f(d), 0);
  const lists = Object.values(b.histories);
  return {
    sets: b.sets.names.length,
    names: sum((d) => Object.keys(d.labels).length),
    marks: sum((d) => Object.keys(d.scope).length),
    rules: sum(
      (d) => d.rules.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")).length,
    ),
    notes: sum((d) => Object.keys(d.notes).length),
    histories: lists.length,
    runs: lists.reduce((n, l) => n + l.length, 0),
    review: b.review.length,
    queries: b.queries.length,
  };
}

const isScopeState = (v: unknown): v is "in" | "out" => v === "in" || v === "out";

/** A snapshot as a backup holds it: enough shape to compare with, nothing that isn't data. */
const isSnapshot = (v: unknown): v is Snapshot =>
  isRecord(v) &&
  isString(v.target) &&
  typeof v.at === "number" &&
  Number.isFinite(v.at) &&
  (v.run === undefined || isString(v.run)) &&
  (v.kicker === undefined || isString(v.kicker)) &&
  isRecord(v.hosts) &&
  Object.values(v.hosts).every((h) => isRecord(h) && Array.isArray(h.ports));

const isPendingRun = (v: unknown): v is PendingRun =>
  isRecord(v) &&
  isString(v.id) &&
  isString(v.key) &&
  isString(v.title) &&
  typeof v.at === "number" &&
  isString(v.summary) &&
  isRecord(v.diff);

/** One set's names, marks, rules and notes as a file holds them, with anything unsound left out. */
export function readSetData(v: unknown): SetData {
  const d = isRecord(v) ? v : {};
  return {
    labels: ownDict(d.labels, isString),
    scope: ownDict(d.scope, isScopeState),
    rules: isString(d.rules) ? d.rules : "",
    notes: ownDict(d.notes, isNote),
  };
}

/** Scan histories as a file holds them: each run checked, kept under its own target, oldest first. */
export function readHistories(v: unknown): Record<string, Snapshot[]> {
  const histories = ownDict(v, (l): l is Snapshot[] => Array.isArray(l));
  for (const [key, list] of Object.entries(histories)) {
    const kept = list.filter(isSnapshot).filter((s) => s.target === key);
    if (kept.length) histories[key] = kept.sort((a, b) => a.at - b.at);
    else delete histories[key];
  }
  return histories;
}

/**
 * Read a backup file. Anything in it that isn't the right shape is left out (a name that is
 * not text, a run with no hosts), so a damaged file restores what it still holds. A file that
 * isn't a Lattice backup at all is refused with a reason.
 */
export function readBackup(
  text: string,
): { ok: true; backup: Backup; counts: BackupCounts } | { ok: false; error: string } {
  if (text.length > BACKUP_MAX_CHARS)
    return { ok: false, error: "That file is too big to be a Lattice backup." };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file is not a Lattice backup (it isn't JSON)." };
  }
  if (!isRecord(v) || v.kind !== BACKUP_KIND) {
    return { ok: false, error: "That file is not a Lattice backup." };
  }
  if (typeof v.version !== "number" || v.version > BACKUP_VERSION) {
    return {
      ok: false,
      error: "That backup was made by a newer Lattice. Update Lattice, then restore it.",
    };
  }
  const rawSets = isRecord(v.sets) ? v.sets : {};
  const names = [
    DEFAULT_SET,
    ...(Array.isArray(rawSets.names) ? rawSets.names : [])
      .map((n) => (isString(n) ? cleanSetName(n) : null))
      .filter((n): n is string => Boolean(n) && n !== DEFAULT_SET),
  ].filter((n, i, all) => all.indexOf(n) === i);
  const current =
    isString(rawSets.current) && names.includes(rawSets.current) ? rawSets.current : DEFAULT_SET;
  const rawData = isRecord(v.data) ? v.data : {};
  const data = dict<SetData>();
  for (const name of names) {
    data[name] = readSetData(Object.hasOwn(rawData, name) ? rawData[name] : null);
  }
  const histories = readHistories(v.histories);
  const backup: Backup = {
    kind: BACKUP_KIND,
    version: BACKUP_VERSION,
    app: isString(v.app) ? v.app.slice(0, 40) : "",
    at: typeof v.at === "number" && Number.isFinite(v.at) ? v.at : 0,
    sets: { current, names },
    data,
    histories,
    review: Array.isArray(v.review) ? v.review.filter(isPendingRun) : [],
    queries: Array.isArray(v.queries)
      ? v.queries
          .filter(isString)
          .map((q) => q.slice(0, 500))
          .slice(0, 100)
      : [],
  };
  return { ok: true, backup, counts: backupCounts(backup) };
}

/**
 * Put a backup in place of what this browser holds: every set, history, review list and saved
 * search is replaced. False when the browser would not store all of it.
 */
export function restoreBackup(b: Backup): boolean {
  for (const name of loadSets().names) clearSet(name);
  saveSets(b.sets);
  let ok = true;
  for (const name of b.sets.names) {
    const d = b.data[name];
    if (!d) continue;
    saveLabels(d.labels, name);
    saveScope(d.scope, name);
    saveRules(d.rules, name);
    ok = saveNotes(d.notes, name) && ok;
  }
  ok = replaceSnapshots(b.histories) && ok;
  ok = replacePending(b.review).length === b.review.length && ok;
  ok = writeJson(QUERIES_KEY, b.queries) && ok;
  return ok;
}

export type SavedHistory = { key: string; title: string; runs: number; last: number; size: number };
export type SavedSet = { name: string; names: number; marks: number; notes: number; size: number };

/** What this browser holds for Lattice, and roughly how much room each part takes. */
export function savedData(): {
  histories: SavedHistory[];
  sets: SavedSet[];
  review: { runs: number; size: number };
  total: number;
} {
  const histories = Object.entries(allSnapshots())
    .map(([key, list]) => ({
      key,
      title: historyTitle(key),
      runs: list.length,
      last: list.at(-1)?.at ?? 0,
      size: JSON.stringify(list).length,
    }))
    .sort((a, b) => b.size - a.size);
  const sets = loadSets().names.map((name) => ({
    name,
    names: Object.keys(loadLabels(name)).length,
    marks: Object.keys(loadScope(name)).length,
    notes: Object.keys(loadNotes(name)).length,
    size: (["labels", "scope", "rules", "notes"] as const).reduce(
      (n, kind) => n + storedLength(storageKey(kind, name)),
      0,
    ),
  }));
  const review = { runs: loadPending().length, size: storedLength(REVIEW_KEY) };
  const total =
    storedLength(SNAPSHOTS_KEY) +
    review.size +
    sets.reduce((n, s) => n + s.size, 0) +
    storedLength(QUERIES_KEY);
  return { histories, sets, review, total };
}

/**
 * A history's key, readable: "import|bbot|192.0.2.0/24|subdomain-enum" → "192.0.2.0/24 ·
 * bbot · subdomain-enum".
 */
export function historyTitle(key: string): string {
  const parts = key.split("|").filter(Boolean);
  if (parts[0] === "import" && parts.length >= 3) {
    return [parts[2], parts[1], ...parts.slice(3)].join(" · ");
  }
  return parts.join(" · ") || key;
}

/** About how much room a stored text takes, for people: "12 KB", "1.4 MB". */
export function sizeLabel(chars: number): string {
  // Browsers count stored text in UTF-16 code units: two bytes each.
  const bytes = chars * 2;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

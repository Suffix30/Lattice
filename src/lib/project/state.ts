/**
 * The page's side of a project on disk. While a project is open, its names, scope marks,
 * rules, statuses and notes live in a set of the same name, and the histories of the runs
 * loaded since it was opened belong to it. That is what is saved to the project folder, and
 * what opening it puts back. Which project is open is kept in this browser.
 */
import { readHistories, readSetData, type SetData } from "@/lib/backup";
import { dict } from "@/lib/dict";
import { VERSION } from "@/lib/diagnostics";
import { loadLabels, saveLabels } from "@/lib/graph/labels";
import { loadNotes, saveNotes } from "@/lib/graph/notes";
import { loadScope, saveScope } from "@/lib/graph/scope";
import { loadRules, saveRules } from "@/lib/graph/scoperules";
import { cleanSetName } from "@/lib/graph/sets";
import type { Snapshot } from "@/lib/monitor/snapshot";
import { allSnapshots, replaceSnapshots } from "@/lib/monitor/store";
import { isRecord, isString, isStringList, readJson, removeKey, writeJson } from "@/lib/storage";

export const PROJECT_KIND = "lattice-project";
const PROJECT_VERSION = 1;
const ACTIVE_KEY = "lattice.project";

export type ProjectState = {
  kind: typeof PROJECT_KIND;
  version: number;
  app: string;
  at: number;
  set: SetData;
  histories: Record<string, Snapshot[]>;
};

/** The project open in this page: its id on disk, its name, its set and its histories. */
export type ActiveProject = { id: string; name: string; set: string; keys: string[] };

const isActive = (v: unknown): v is ActiveProject =>
  isRecord(v) &&
  isString(v.id) &&
  /^[a-f0-9]{16}$/.test(v.id) &&
  isString(v.name) &&
  isString(v.set) &&
  isStringList(v.keys);

export function loadActive(): ActiveProject | null {
  return readJson(ACTIVE_KEY, isActive, null);
}

export function saveActive(p: ActiveProject | null): void {
  if (p) writeJson(ACTIVE_KEY, p);
  else removeKey(ACTIVE_KEY);
}

/** The set a project's names and marks are kept in: the project's own name. */
export function projectSet(name: string): string {
  return cleanSetName(name) ?? "Project";
}

/** A run of this history was loaded while the project was open: it belongs to the project. */
export function withHistory(p: ActiveProject, key: string): ActiveProject {
  return p.keys.includes(key) ? p : { ...p, keys: [...p.keys, key] };
}

/** What is saved to the project folder, from what this browser holds for it. */
export function projectState(p: ActiveProject, now = Date.now()): ProjectState {
  const all = allSnapshots();
  const histories = dict<Snapshot[]>();
  for (const key of p.keys) if (Object.hasOwn(all, key)) histories[key] = all[key];
  return {
    kind: PROJECT_KIND,
    version: PROJECT_VERSION,
    app: VERSION,
    at: now,
    set: {
      labels: loadLabels(p.set),
      scope: loadScope(p.set),
      rules: loadRules(p.set),
      notes: loadNotes(p.set),
    },
    histories,
  };
}

/**
 * A project's saved state, checked like any file (it may have been edited by hand): null when
 * there is none yet, an error when it is not one Lattice can read.
 */
export function readProjectState(
  text: string | null,
): { ok: true; state: ProjectState | null } | { ok: false; error: string } {
  if (text === null) return { ok: true, state: null };
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { ok: false, error: "The project's saved state is damaged (it isn't JSON)." };
  }
  if (!isRecord(v) || v.kind !== PROJECT_KIND) {
    return { ok: false, error: "The project's saved state is not one Lattice wrote." };
  }
  if (typeof v.version !== "number" || v.version > PROJECT_VERSION) {
    return {
      ok: false,
      error: "This project was saved by a newer Lattice. Update Lattice, then open it.",
    };
  }
  return {
    ok: true,
    state: {
      kind: PROJECT_KIND,
      version: PROJECT_VERSION,
      app: isString(v.app) ? v.app.slice(0, 40) : "",
      at: typeof v.at === "number" && Number.isFinite(v.at) ? v.at : 0,
      set: readSetData(v.set),
      histories: readHistories(v.histories),
    },
  };
}

/**
 * Put a project's saved state in this browser: its set takes the saved names and marks, and
 * its histories replace this browser's runs of the same scans. Other histories are left as
 * they are. False when the browser would not store all of it.
 */
export function applyProjectState(set: string, state: ProjectState): boolean {
  saveLabels(state.set.labels, set);
  saveScope(state.set.scope, set);
  saveRules(state.set.rules, set);
  let ok = saveNotes(state.set.notes, set);
  if (Object.keys(state.histories).length) {
    const all = allSnapshots();
    for (const [key, list] of Object.entries(state.histories)) all[key] = list;
    ok = replaceSnapshots(all) && ok;
  }
  return ok;
}

/**
 * Where you are with each host and finding: a status (to do, interesting, tested, false
 * positive) and a note. Stored in the browser inside the set in use (see sets.ts), like names
 * and scope marks: a host by its address, so the status follows it from scan to scan; anything
 * else by its node id.
 */
import { dict, own, ownDict } from "@/lib/dict";
import { addressFromId } from "@/lib/graph/labels";
import { DEFAULT_SET, storageKey } from "@/lib/graph/sets";
import type { GraphNode } from "@/lib/graph/types";
import { cleanScanText } from "@/lib/text";

export const STATUSES = ["todo", "interesting", "tested", "false-positive"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  todo: "To do",
  interesting: "Interesting",
  tested: "Tested",
  "false-positive": "False positive",
};

/** The key you press to set each, on the selected node. */
export const STATUS_KEY: Record<Status, string> = {
  todo: "t",
  interesting: "i",
  tested: "d",
  "false-positive": "x",
};

export const STATUS_COLOR: Record<Status, string> = {
  todo: "#f5c26b",
  interesting: "#ff6b6b",
  tested: "#5ee6a0",
  "false-positive": "#8b95a1",
};

export type Note = { status?: Status; note?: string; at: number };
export type Notes = Record<string, Note>;

/** Longest note kept. */
export const NOTE_MAX = 2000;

/** The key a node's status and note are kept under: a host's address, or the node's id. */
export function noteKey(id: string): string {
  return addressFromId(id) ?? id;
}

const isNote = (v: unknown): v is Note => {
  if (!v || typeof v !== "object") return false;
  const n = v as Record<string, unknown>;
  return (
    (n.status === undefined || STATUSES.includes(n.status as Status)) &&
    (n.note === undefined || typeof n.note === "string") &&
    typeof n.at === "number"
  );
};

export function loadNotes(set = DEFAULT_SET): Notes {
  try {
    const v = JSON.parse(localStorage.getItem(storageKey("notes", set)) ?? "{}") as unknown;
    return ownDict(v, isNote);
  } catch {
    return dict();
  }
}

export function saveNotes(notes: Notes, set = DEFAULT_SET): boolean {
  try {
    localStorage.setItem(storageKey("notes", set), JSON.stringify(notes));
    return true;
  } catch {
    return false;
  }
}

/**
 * The notes with one entry changed. `status: null` clears the status, an empty note clears the
 * note; an entry with neither is removed.
 */
export function withNote(
  notes: Notes,
  key: string,
  change: { status?: Status | null; note?: string },
  now = Date.now(),
): Notes {
  const next = dict<Note>();
  for (const [k, v] of Object.entries(notes)) next[k] = v;
  const cur = own(notes, key);
  const status = change.status === undefined ? cur?.status : (change.status ?? undefined);
  const raw = change.note === undefined ? cur?.note : change.note;
  const note = raw ? cleanScanText(raw, true).trim().slice(0, NOTE_MAX) : undefined;
  if (!status && !note) delete next[key];
  else next[key] = { ...(status ? { status } : {}), ...(note ? { note } : {}), at: now };
  return next;
}

export function noteFor(notes: Notes, id: string): Note | undefined {
  return own(notes, noteKey(id));
}

/**
 * The nodes to step through with the keyboard: those with a status, to do first, then
 * interesting, tested and false positive, each in label order.
 */
export function marked(nodes: GraphNode[], notes: Notes): GraphNode[] {
  const rank = (n: GraphNode) => {
    const s = noteFor(notes, n.id)?.status;
    return s ? STATUSES.indexOf(s) : -1;
  };
  return nodes
    .filter((n) => rank(n) >= 0)
    .sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

/** The next (or previous) node in `list` after `current`, wrapping round. */
export function stepFrom(list: GraphNode[], current: string | null, dir: 1 | -1): string | null {
  if (!list.length) return null;
  const at = current ? list.findIndex((n) => n.id === current) : -1;
  if (at < 0) return (dir === 1 ? list[0] : list[list.length - 1]).id;
  return list[(at + dir + list.length) % list.length].id;
}

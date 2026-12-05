/**
 * What a watch is asking you to look at: the changes its runs raised, each unread until you
 * mark it reviewed. Kept per watch beside its inventory, so an overnight run never replaces
 * what happened at 02:00 and the unread count survives a restart. Pure functions over the
 * list; the server decides when to save it.
 */
import { importance } from "@/lib/monitor/importance";
import type { Change } from "@/lib/monitor/inventory";

export type InboxItem = {
  /** Unique within the watch: the run's number in its inventory, then the change's place in it. */
  id: string;
  /** The run that raised it (its key) and when. */
  run: string;
  at: number;
  type: Change["type"];
  kind: Change["kind"];
  key: string;
  label: string;
  severity?: string;
  /** When it was marked reviewed (milliseconds); missing while it is unread. */
  reviewed?: number;
};

/** The newest unread changes kept; older ones are dropped rather than growing without limit. */
export const MAX_UNREAD = 2000;
/** The newest reviewed changes kept, as a short history. */
export const MAX_REVIEWED = 300;

/** Add one run's changes to the list (unread) and trim it. Returns the new list. */
export function addToInbox(
  items: InboxItem[],
  run: { seq: number; key: string; at: number },
  changes: Change[],
): InboxItem[] {
  if (!changes.length) return items;
  const added = changes.map((c, i): InboxItem => ({
    id: `${run.seq}.${i}`,
    run: run.key,
    at: run.at,
    type: c.type,
    kind: c.kind,
    key: c.key,
    label: c.label,
    ...(c.severity ? { severity: c.severity } : {}),
  }));
  return trim([...items, ...added]);
}

function trim(items: InboxItem[]): InboxItem[] {
  const unread = items.filter((i) => i.reviewed === undefined);
  const read = items.filter((i) => i.reviewed !== undefined);
  const keepUnread = unread.length > MAX_UNREAD ? unread.slice(unread.length - MAX_UNREAD) : unread;
  const keepRead =
    read.length > MAX_REVIEWED
      ? read.sort((a, b) => (a.reviewed ?? 0) - (b.reviewed ?? 0)).slice(read.length - MAX_REVIEWED)
      : read;
  if (keepUnread.length === unread.length && keepRead.length === read.length) return items;
  const keep = new Set([...keepUnread, ...keepRead]);
  return items.filter((i) => keep.has(i));
}

export const unreadCount = (items: InboxItem[] | undefined): number =>
  items ? items.filter((i) => i.reviewed === undefined).length : 0;

/**
 * Mark some changes reviewed (or unread again), or all of them. Returns how many changed.
 * An id that isn't in the list is ignored.
 */
export function mark(
  items: InboxItem[],
  which: string[] | "all",
  reviewed: boolean,
  now: number,
): number {
  const wanted = which === "all" ? null : new Set(which);
  let changed = 0;
  for (const item of items) {
    if (wanted && !wanted.has(item.id)) continue;
    const isRead = item.reviewed !== undefined;
    if (reviewed && !isRead) {
      item.reviewed = now;
      changed += 1;
    } else if (!reviewed && isRead) {
      delete item.reviewed;
      changed += 1;
    }
  }
  return changed;
}

/** Unread first, most important first, then the newest; reviewed ones last, newest first. */
export function ordered(items: InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => {
    const ar = a.reviewed !== undefined;
    const br = b.reviewed !== undefined;
    if (ar !== br) return ar ? 1 : -1;
    if (ar) return (b.reviewed ?? 0) - (a.reviewed ?? 0);
    return (
      importance(b) - importance(a) ||
      b.at - a.at ||
      a.label.localeCompare(b.label) ||
      a.id.localeCompare(b.id)
    );
  });
}

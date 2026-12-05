import { describe, expect, it } from "vitest";
import {
  addToInbox,
  mark,
  MAX_REVIEWED,
  MAX_UNREAD,
  ordered,
  unreadCount,
  type InboxItem,
} from "@/lib/monitor/inbox";
import type { Change } from "@/lib/monitor/inventory";

const change = (
  type: Change["type"],
  kind: Change["kind"],
  label: string,
  severity?: string,
): Change => ({ type, kind, key: `${kind}:${label}`, label, ...(severity ? { severity } : {}) });

const run = (seq: number, at = seq * 1000) => ({ seq, key: `run-${seq}`, at });

describe("the unread list", () => {
  it("adds a run's changes as unread, with ids that stay unique across runs", () => {
    let items: InboxItem[] = [];
    items = addToInbox(items, run(2), [change("new", "host", "a"), change("new", "port", "b")]);
    items = addToInbox(items, run(3), [change("new", "finding", "c", "HIGH")]);
    expect(items.map((i) => i.id)).toEqual(["2.0", "2.1", "3.0"]);
    expect(unreadCount(items)).toBe(3);
    expect(items[2]).toMatchObject({ run: "run-3", severity: "HIGH", kind: "finding" });
  });

  it("leaves the list alone for a run that raised nothing", () => {
    const items: InboxItem[] = [];
    expect(addToInbox(items, run(1), [])).toBe(items);
  });

  it("marks some changes reviewed and the count drops", () => {
    let items = addToInbox([], run(2), [change("new", "host", "a"), change("new", "host", "b")]);
    expect(mark(items, ["2.0"], true, 5000)).toBe(1);
    expect(unreadCount(items)).toBe(1);
    expect(items[0].reviewed).toBe(5000);
    // Again: nothing more to change. An id that isn't there is ignored.
    expect(mark(items, ["2.0", "9.9"], true, 6000)).toBe(0);
    expect(items[0].reviewed).toBe(5000);
    items = items.slice();
  });

  it("marks everything reviewed, and can put a change back as unread", () => {
    const items = addToInbox([], run(2), [change("new", "host", "a"), change("gone", "port", "b")]);
    expect(mark(items, "all", true, 1)).toBe(2);
    expect(unreadCount(items)).toBe(0);
    expect(mark(items, ["2.1"], false, 2)).toBe(1);
    expect(unreadCount(items)).toBe(1);
    expect(items[1].reviewed).toBeUndefined();
  });

  it("counts nothing for a watch that has no list yet", () => {
    expect(unreadCount(undefined)).toBe(0);
    expect(unreadCount([])).toBe(0);
  });

  it("orders unread by importance, then reviewed after, newest first", () => {
    let items = addToInbox([], run(2), [change("gone", "host", "g"), change("new", "port", "p")]);
    items = addToInbox(items, run(3), [
      change("new", "finding", "f", "MEDIUM"),
      change("new", "host", "h"),
    ]);
    mark(items, ["2.1"], true, 10);
    mark(items, ["3.1"], true, 20);
    expect(ordered(items).map((i) => i.label)).toEqual(["f", "g", "h", "p"]);
  });

  it("keeps the unread list and the reviewed history within their limits", () => {
    let items: InboxItem[] = [];
    const many = Array.from({ length: MAX_UNREAD + 10 }, (_v, i) => change("new", "host", `h${i}`));
    items = addToInbox(items, run(2), many);
    expect(items).toHaveLength(MAX_UNREAD);
    // The oldest were the ones dropped.
    expect(items[0].label).toBe("h10");

    mark(items, "all", true, 1);
    items = addToInbox(items, run(3), [change("new", "host", "fresh")]);
    expect(unreadCount(items)).toBe(1);
    expect(items.filter((i) => i.reviewed !== undefined)).toHaveLength(MAX_REVIEWED);
  });
});

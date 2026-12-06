/**
 * In / out of scope, per host, kept in the browser (like names). Lets you mark what a
 * bug-bounty program covers and dim or hide the rest. Keyed by address (IP or hostname),
 * inside the set in use (see sets.ts).
 */
import { dict, ownDict, own } from "@/lib/dict";
import { addressFromId } from "@/lib/graph/labels";
import { DEFAULT_SET, storageKey } from "@/lib/graph/sets";

export type ScopeState = "in" | "out";
export type ScopeMap = Record<string, ScopeState>;

export function loadScope(set = DEFAULT_SET): ScopeMap {
  try {
    const v = JSON.parse(localStorage.getItem(storageKey("scope", set)) ?? "{}") as unknown;
    return ownDict(v, (s): s is ScopeState => s === "in" || s === "out");
  } catch {
    return dict();
  }
}

export function saveScope(scope: ScopeMap, set = DEFAULT_SET): void {
  try {
    localStorage.setItem(storageKey("scope", set), JSON.stringify(scope));
  } catch {
    /* storage off — scope just won't persist. */
  }
}

/** The scope set for a graph node's host, or null if untagged. */
export function scopeFor(scope: ScopeMap | undefined, id: string): ScopeState | null {
  if (!scope) return null;
  const addr = addressFromId(id);
  return addr ? (own(scope, addr) ?? null) : null;
}

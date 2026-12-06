/**
 * In / out of scope, per host, kept in the browser (like names). Lets you mark what a
 * bug-bounty program covers and dim or hide the rest. Keyed by address (IP or hostname),
 * inside the set in use (see sets.ts).
 */
import { own } from "@/lib/dict";
import { addressFromId } from "@/lib/graph/labels";
import { DEFAULT_SET, storageKey } from "@/lib/graph/sets";
import { readDict, writeJson } from "@/lib/storage";

export type ScopeState = "in" | "out";
export type ScopeMap = Record<string, ScopeState>;

const isScopeState = (s: unknown): s is ScopeState => s === "in" || s === "out";

export function loadScope(set = DEFAULT_SET): ScopeMap {
  return readDict(storageKey("scope", set), isScopeState);
}

/** With storage off, scope just won't persist. */
export function saveScope(scope: ScopeMap, set = DEFAULT_SET): void {
  writeJson(storageKey("scope", set), scope);
}

/** The scope set for a graph node's host, or null if untagged. */
export function scopeFor(scope: ScopeMap | undefined, id: string): ScopeState | null {
  if (!scope) return null;
  const addr = addressFromId(id);
  return addr ? (own(scope, addr) ?? null) : null;
}

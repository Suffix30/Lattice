/**
 * In / out of scope, per host, kept in the browser (like names). Lets you mark what a
 * bug-bounty program covers and dim or hide the rest. Keyed by address (IP or hostname).
 */
import { addressFromId } from "@/lib/graph/labels";

const KEY = "lattice.scope";

export type ScopeState = "in" | "out";
export type ScopeMap = Record<string, ScopeState>;

export function loadScope(): ScopeMap {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return v && typeof v === "object" ? (v as ScopeMap) : {};
  } catch {
    return {};
  }
}

export function saveScope(scope: ScopeMap): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(scope));
  } catch {
    /* storage off — scope just won't persist. */
  }
}

/** The scope set for a graph node's host, or null if untagged. */
export function scopeFor(scope: ScopeMap | undefined, id: string): ScopeState | null {
  if (!scope) return null;
  const addr = addressFromId(id);
  return addr ? (scope[addr] ?? null) : null;
}

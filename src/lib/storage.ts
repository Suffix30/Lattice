/**
 * Everything Lattice keeps in the browser goes through here. A stored value is only ever text
 * someone (or an older version, or another tab, or a hand edit in DevTools) put there, so it is
 * read through a check and falls back when it is missing, not JSON, or the wrong shape. None of
 * these functions throws: storage can be blocked, full, or absent (private windows, tests, the
 * server), and the page should then just carry on without remembering anything.
 *
 * Tables keyed by text from a scan come back with no prototype (see dict.ts), so a host
 * named `__proto__` or `constructor` is an ordinary entry.
 */
import { ownDict } from "@/lib/dict";

/** A plain type guard: true when the value has the shape the caller expects. */
export type Check<T> = (value: unknown) => value is T;

export const isString: Check<string> = (v): v is string => typeof v === "string";
export const isFiniteNumber: Check<number> = (v): v is number =>
  typeof v === "number" && Number.isFinite(v);
export const isStringList: Check<string[]> = (v): v is string[] =>
  Array.isArray(v) && v.every(isString);
/** A plain object (not null, not an array). */
export const isRecord: Check<Record<string, unknown>> = (v): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The browser's storage, or null when there is none or touching it throws. */
function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The stored text under `key`, or null when absent or unreadable. */
function rawGet(key: string): string | null {
  try {
    const raw = storage()?.getItem(key);
    return typeof raw === "string" ? raw : null;
  } catch {
    return null;
  }
}

/** Text kept as it is (not JSON). `fallback` when missing, or when `check` refuses it. */
export function readText<F>(
  key: string,
  fallback: F,
  check?: (text: string) => boolean,
): string | F {
  const raw = rawGet(key);
  if (raw === null) return fallback;
  try {
    return !check || check(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}

/** A JSON value. `fallback` when missing, not JSON, or when `check` refuses what it parsed to. */
export function readJson<T, F = T>(key: string, check: Check<T>, fallback: F): T | F {
  const raw = rawGet(key);
  if (raw === null) return fallback;
  try {
    const value: unknown = JSON.parse(raw);
    return check(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

/**
 * A JSON object read as a table with no prototype, keeping the entries `keep` accepts. Missing,
 * not JSON, or not an object gives an empty table.
 */
export function readDict<T>(key: string, keep: Check<T>): Record<string, T> {
  const raw = rawGet(key);
  let value: unknown = null;
  if (raw !== null) {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  return ownDict(value, keep);
}

/** A JSON array, keeping the items `keep` accepts. Missing, not JSON, or not a list gives []. */
export function readList<T>(key: string, keep: Check<T>): T[] {
  const value = readJson<unknown[]>(key, Array.isArray, []);
  return value.filter(keep);
}

/** How many characters are stored under `key` (0 when none), for showing what takes room. */
export function storedLength(key: string): number {
  return rawGet(key)?.length ?? 0;
}

/** Store text as it is. False when the browser refuses (full, blocked, absent). */
export function writeText(key: string, text: string): boolean {
  try {
    const s = storage();
    if (!s) return false;
    s.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/** Store a value as JSON. False when it can't be written as JSON or the browser refuses. */
export function writeJson(key: string, value: unknown): boolean {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" && writeText(key, text);
  } catch {
    return false;
  }
}

/** Forget a key. False when the browser refuses; a key that was never there counts as gone. */
export function removeKey(key: string): boolean {
  try {
    const s = storage();
    if (!s) return false;
    s.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

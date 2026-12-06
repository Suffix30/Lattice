/**
 * Tables keyed by text from a scan. A host may be named `__proto__`, `constructor` or
 * `toString`, and a plain `{}` answers `table["constructor"]` with a function and swallows a
 * write to `table["__proto__"]`. These keep such names as ordinary keys. Tables read back from
 * JSON (localStorage, a file on disk) are plain objects, so reads go through `own`.
 */

/** An empty table with no prototype, so every key is an ordinary one. */
export function dict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** A table from pairs. */
export function dictFrom<T>(pairs: Iterable<readonly [string, T]>): Record<string, T> {
  const out = dict<T>();
  for (const [k, v] of pairs) out[k] = v;
  return out;
}

/** A copy of a table (plain or not) as a table with no prototype. */
export function copyDict<T>(table: Record<string, T>): Record<string, T> {
  return dictFrom(Object.entries(table));
}

/** A copy of an object's own entries as a table, keeping the values `keep` accepts. */
export function ownDict<T>(value: unknown, keep: (v: unknown) => v is T): Record<string, T> {
  const out = dict<T>();
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value)) if (keep(v)) out[k] = v;
  return out;
}

/** The value under `key`, only when the table itself has it (never one it inherits). */
export function own<T>(table: Record<string, T> | null | undefined, key: string): T | undefined {
  return table && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Whether the table itself has `key`. */
export function hasOwn(table: object | null | undefined, key: string): boolean {
  return Boolean(table) && Object.hasOwn(table as object, key);
}

/**
 * Set `key` on a table that may be a plain object. Unlike `table[key] = value`, a key named
 * `__proto__` becomes an own entry (and is written out by JSON.stringify) instead of
 * replacing the table's prototype.
 */
export function put<T>(table: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(table, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

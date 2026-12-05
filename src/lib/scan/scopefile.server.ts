/**
 * Reads the scope file named at launch with LATTICE_SCOPE. It is read again for every check,
 * so an edit by hand takes effect at the next run; nothing in the page can name or write it.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseScopeFile, type ScopeFile } from "@/lib/scan/scopefile";

/** The scope file's path, or null when Lattice was started without one. */
export function scopePath(): string | null {
  const named = process.env.LATTICE_SCOPE?.trim();
  return named ? resolve(named) : null;
}

/** The scope file as it is now, or null when there is none. A file that can't be read allows nothing. */
export async function loadScope(): Promise<ScopeFile | null> {
  const path = scopePath();
  if (!path) return null;
  try {
    return parseScopeFile(await readFile(path, "utf8"));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return {
      rules: [],
      problems: [`Lattice can't read the scope file at ${path} (${code ?? "error"}).`],
    };
  }
}

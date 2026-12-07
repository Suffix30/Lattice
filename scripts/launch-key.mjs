/**
 * Lattice's launch key: a random secret every server function call must carry. It is made
 * once, kept in an owner-only file in the data folder, and reused across restarts, so a page
 * opened at the keyed address keeps working after the server restarts. `LATTICE_KEY` set in
 * the environment is used instead of the file.
 *
 * Plain JavaScript so `npm start`, the dev server's config and the server itself share it.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** What a key may look like: base64url, so it fits in an address fragment and a header as is. */
export const KEY_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;

let cached;

/** Lattice's data folder: LATTICE_HOME, or ~/.lattice. */
export function dataDir() {
  const home = process.env.LATTICE_HOME?.trim();
  return home ? home : join(homedir(), ".lattice");
}

export function keyPath() {
  return join(dataDir(), "launch.key");
}

function readKeyFile(path) {
  try {
    const text = readFileSync(path, "utf8").trim();
    if (KEY_PATTERN.test(text)) {
      // Tighten a file someone loosened by hand. Windows keeps the user profile's own rights.
      if (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0)
        chmodSync(path, 0o600);
      return text;
    }
    throw new Error(`${path} does not hold a Lattice key. Delete it and start Lattice again.`);
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    throw e;
  }
}

/** The launch key, made and saved the first time it is asked for. Throws on a bad LATTICE_KEY. */
export function launchKey() {
  const fromEnv = process.env.LATTICE_KEY?.trim();
  if (fromEnv) {
    if (!KEY_PATTERN.test(fromEnv)) {
      throw new Error(
        "LATTICE_KEY must be 16 to 256 letters, digits, - or _. Unset it to use the saved key.",
      );
    }
    return fromEnv;
  }
  if (cached) return cached;
  const path = keyPath();
  let key = readKeyFile(path);
  if (!key) {
    mkdirSync(dataDir(), { recursive: true });
    const made = randomBytes(32).toString("base64url");
    try {
      // "wx": never replace a key another copy of Lattice wrote a moment ago.
      writeFileSync(path, `${made}\n`, { mode: 0o600, flag: "wx" });
      key = made;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw e;
      key = readKeyFile(path);
    }
  }
  cached = key;
  return key;
}

/**
 * The key Lattice already uses, without making one: LATTICE_KEY, or the saved file. Null when
 * Lattice hasn't started here yet. For programs that talk to a running Lattice.
 */
export function savedKey() {
  const fromEnv = process.env.LATTICE_KEY?.trim();
  if (fromEnv) return KEY_PATTERN.test(fromEnv) ? fromEnv : null;
  return readKeyFile(keyPath());
}

/** The address to open, with the key in the fragment (never sent to the server in the URL). */
export function keyedAddress(port, host = "localhost") {
  return `http://${host}:${port}/#k=${launchKey()}`;
}

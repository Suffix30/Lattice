/**
 * Read a file another program may still be writing, such as the output.json of a BBOT scan
 * running in a terminal or a container. Each call reads from a byte offset to the end and
 * hands back whole lines only, so an event caught mid-write waits for the next read.
 * The file is read on this computer (or inside one of its WSL distros); nothing is sent
 * anywhere else.
 */
import { spawn } from "node:child_process";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DATA_FOLDER_REFUSAL,
  pointsAtDataFolder,
  refuseDataFolder,
  WSL_DATA_GUARD,
  wslDataFolder,
} from "@/lib/scan/datafolder.server";
import { findLocation } from "@/lib/scan/locations.server";
import { FOLLOWABLE, isNetworkPath, NETWORK_REFUSAL, NOT_FOLLOWABLE } from "@/lib/scan/pathrules";
import type { FileTail } from "@/lib/scan/types";

/** Most bytes one read returns. A big backlog arrives over a few reads instead of one. */
const MAX_READ = 4_000_000;
const WSL_TIMEOUT = 20_000;

/**
 * One read of an event file. It checks no request, so the callers do: Follow checks the page
 * that asked, and the background monitor reads only folders the owner named in a file or an
 * environment variable. It does refuse, whoever asks, anything inside Lattice's own data
 * folder: that holds the webhook address, the launch key and every watch's history.
 */
export async function followFile(
  location: string,
  path: string,
  offset: number,
  skip: boolean,
): Promise<FileTail> {
  const clean = path.trim().replace(/^["']|["']$/g, "");
  if (!FOLLOWABLE.test(clean)) throw new Error(NOT_FOLLOWABLE);

  // This computer needs no look-up (which would also list WSL distros and VMs).
  if (location === "local") {
    const read = await readLocal(await resolveLocalFile(clean), offset, clean);
    return cut(read.bytes, read.start, read.size, offset, skip);
  }
  const loc = await findLocation(location);
  if (pointsAtDataFolder(clean)) throw new Error(DATA_FOLDER_REFUSAL);
  const read = loc.kind === "wsl" ? await readWsl(loc.name, clean, offset) : null;
  if (!read) throw new Error("Follow reads files on this PC or in a WSL distro.");
  return cut(read.bytes, read.start, read.size, offset, skip);
}

type Read = { bytes: Buffer; start: number; size: number };

/**
 * Keep whole lines only. `start` is where `bytes` begins in the file. A newline byte never
 * sits inside a multi-byte UTF-8 character, so cutting there never splits a character.
 */
function cut(bytes: Buffer, start: number, size: number, asked: number, skip: boolean): FileTail {
  const reset = start < asked;
  // A full read means the file goes on. A short one reached the end, even when the last
  // line is unfinished: that line may never be completed (a scan killed mid-write).
  const more = bytes.length >= MAX_READ;
  let from = 0;
  // Last time the read stopped inside one very long line: drop the rest of that line.
  if (skip && !reset) {
    const nl = bytes.indexOf(10);
    if (nl === -1) {
      return { text: "", offset: start + bytes.length, size, reset, skip: true, more };
    }
    from = nl + 1;
  }
  const last = bytes.lastIndexOf(10);
  if (last < from) {
    // No complete line yet. If the read was full, this line is longer than a read: skip it.
    return {
      text: "",
      offset: more ? start + bytes.length : start + from,
      size,
      reset,
      skip: more,
      more,
    };
  }
  return {
    text: bytes.subarray(from, last + 1).toString("utf8"),
    offset: start + last + 1,
    size,
    reset,
    skip: false,
    more,
  };
}

export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

/**
 * The real path of a file on this PC that may be followed. A network path is refused first,
 * before `realpath`, `stat` or `open` can touch it (Windows would sign in to that server). The
 * real path (links followed) then gets the same rules: a link to a share, or to a file that
 * is not an event file, or into Lattice's own data folder, is refused too.
 */
export async function resolveLocalFile(path: string): Promise<string> {
  const given = expandHome(path);
  if (isNetworkPath(given)) throw new Error(NETWORK_REFUSAL);
  let real: string;
  try {
    real = await realpath(given);
  } catch {
    // Not there, or not readable: opening it says which. The data folder still stays closed.
    await refuseDataFolder(given);
    return given;
  }
  if (isNetworkPath(real)) throw new Error(NETWORK_REFUSAL);
  if (!FOLLOWABLE.test(real)) throw new Error(NOT_FOLLOWABLE);
  await refuseDataFolder(real);
  return real;
}

/** The same for a folder a watch reads (the extension rule does not apply). */
export async function resolveLocalFolder(path: string): Promise<string> {
  const given = expandHome(path);
  if (isNetworkPath(given)) throw new Error(NETWORK_REFUSAL);
  let real: string;
  try {
    real = await realpath(given);
  } catch {
    await refuseDataFolder(given);
    return given;
  }
  if (isNetworkPath(real)) throw new Error(NETWORK_REFUSAL);
  await refuseDataFolder(real);
  return real;
}

async function readLocal(path: string, offset: number, shown = path): Promise<Read> {
  let fh;
  try {
    fh = await open(path, "r");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      code === "ENOENT"
        ? `There is no file at ${shown} on this PC. For a file inside WSL, pick that distro.`
        : code === "EACCES" || code === "EPERM"
          ? `Lattice isn't allowed to read ${shown}.`
          : `Lattice couldn't open ${shown}.`,
    );
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error(`${shown} is not a file.`);
    const start = st.size < offset ? 0 : offset;
    const len = Math.min(MAX_READ, st.size - start);
    const bytes = Buffer.alloc(len);
    const { bytesRead } = len ? await fh.read(bytes, 0, len, start) : { bytesRead: 0 };
    return { bytes: bytes.subarray(0, bytesRead), start, size: st.size };
  } finally {
    await fh.close();
  }
}

/**
 * Inside WSL: print the size on the first line, then the bytes from the offset on.
 * The path and numbers are passed as arguments, never pasted into the script.
 */
const WSL_READ = [
  'f=$1; DATA=$4; case $f in "~") f=$HOME ;; "~/"*) f=$HOME/${f#"~/"} ;; esac',
  '[ -e "$f" ] || { echo "missing" >&2; exit 3; }',
  WSL_DATA_GUARD,
  '[ -f "$f" ] || { echo "notfile" >&2; exit 4; }',
  '[ -r "$f" ] || { echo "denied" >&2; exit 5; }',
  'size=$(stat -c %s -- "$f") || exit 6',
  'off=$2; [ "$size" -lt "$off" ] && off=0',
  'echo "$size $off"',
  'tail -c +$((off + 1)) -- "$f" | head -c "$3"',
].join("\n");

function readWsl(distro: string, path: string, offset: number): Promise<Read> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "wsl",
      [
        "-d",
        distro,
        "-e",
        "bash",
        "-c",
        WSL_READ,
        "bash",
        path,
        String(offset),
        String(MAX_READ),
        wslDataFolder() ?? "",
      ],
      { windowsHide: true },
    );
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => child.kill(), WSL_TIMEOUT);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not reach WSL (${distro}): ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const why = err.replace(/\0/g, "");
      if (code !== 0) {
        reject(
          new Error(
            /datafolder/.test(why)
              ? DATA_FOLDER_REFUSAL
              : /missing/.test(why)
                ? `There is no file at ${path} in ${distro}.`
                : /notfile/.test(why)
                  ? `${path} is not a file.`
                  : /denied/.test(why)
                    ? `${distro} won't let Lattice read ${path}.`
                    : `Lattice couldn't read ${path} in ${distro}. ${why.trim().split(/\r?\n/)[0] ?? ""}`.trim(),
          ),
        );
        return;
      }
      const all = Buffer.concat(out);
      const nl = all.indexOf(10);
      const head = nl === -1 ? "" : all.subarray(0, nl).toString("utf8").trim();
      const m = head.match(/^(\d+) (\d+)$/);
      if (!m) {
        reject(new Error(`Lattice couldn't read ${path} in ${distro}.`));
        return;
      }
      resolve({ bytes: all.subarray(nl + 1), start: Number(m[2]), size: Number(m[1]) });
    });
    child.stdin.end();
  });
}

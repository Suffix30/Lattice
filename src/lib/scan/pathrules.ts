/**
 * Which paths Follow and the folder watches may open. Pure, so it can be tested without a disk.
 *
 * A network path (`\\server\share\scan.json`) is never opened: Windows answers the first
 * touch of one by signing in to that server with the user's credentials, and whoever
 * names the server learns who is asking. The check has to come before anything (`open`,
 * `stat`, `realpath`) touches the path.
 */

/** The one message for every kind of network path. */
export const NETWORK_REFUSAL =
  "Lattice doesn't read files on a network share (\\\\server\\share). Opening one makes Windows " +
  "sign in to that server. Copy the file to this PC and follow the copy.";

/** Only event files can be followed, not any file on the machine. */
export const FOLLOWABLE = /\.(json|jsonl|ndjson)$/i;
export const NOT_FOLLOWABLE = "Follow a BBOT output.json (a .json, .jsonl or .ndjson file).";

/** Device-namespace names (after `\\?\`) that lead to another computer. */
const REMOTE_DEVICE =
  /(?:^|[\\/])(?:UNC|Mup|LanmanRedirector|LanmanWorkstation|WebDavRedirector)(?:[\\/]|$)/i;
/** `\\wsl.localhost\Ubuntu\...` and `\\wsl$\Ubuntu\...` are WSL's own view of a distro, on this PC. */
const WSL_SHARE = /^[\\/]{2}(?:wsl\.localhost|wsl\$)(?:[\\/]|$)/i;

/**
 * Whether a path names a file on another computer: `\\server\share`, `//server/share`,
 * `\\?\UNC\server\share`, `\\.\UNC\server\share` and the like. `//…` is a network path
 * on Windows only (elsewhere it is an ordinary path); the backslash forms are never ordinary.
 * Windows' own door into a WSL distro (`\\wsl.localhost\…`) is not one.
 */
export function isNetworkPath(path: string, platform: string = process.platform): boolean {
  const p = path.trim();
  // The device namespaces: \\?\C:\x is a local file, \\?\UNC\server\share is not. `\??\` is
  // the same namespace as the system itself names it.
  const device = p.match(/^[\\/]{2}[?.][\\/](.*)$/s) ?? p.match(/^[\\/]\?\?[\\/](.*)$/s);
  if (device) return REMOTE_DEVICE.test(device[1]);
  if (WSL_SHARE.test(p)) return false;
  // Two separators at the start, and the first is a backslash or the system is Windows.
  if (/^(?:\\[\\/]|\/\\)/.test(p)) return true;
  return platform === "win32" && /^[\\/]{2}/.test(p);
}

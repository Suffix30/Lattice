/**
 * WSL's link to Windows programs (the WSLInterop binary format) is shared by every distro, and
 * one with systemd that shuts down removes it for all of them: a WSL bug
 * (https://github.com/microsoft/WSL/issues/8952). An AI tool in WSL then can't run Windows'
 * node.exe to reach Lattice ("Exec format error"), and the distro that shut down is often one
 * Lattice started itself, to run nmap.
 *
 * So while Lattice runs on Windows, the monitor puts the link back when a running distro lacks
 * it: the same entry WSL adds at start-up, written as root through wsl.exe. No file changes,
 * and nothing is started: a distro that isn't running is left alone. LATTICE_WSL_LINK=off
 * turns it off.
 */
import { capture } from "@/lib/scan/locations.server";
import { parseWslList } from "@/lib/scan/osparse";

/** As WSL registers it. */
export const WSL_LINK = ":WSLInterop:M::MZ::/init:P";

const BINFMT = "/proc/sys/fs/binfmt_misc";

/** Run in a running distro, as root: says "ok" when the link is there, else adds it. */
export const LINK_SCRIPT = [
  `if [ -e ${BINFMT}/WSLInterop ]; then echo ok; exit 0; fi`,
  `[ -w ${BINFMT}/register ] || exit 3`,
  `echo '${WSL_LINK}' > ${BINFMT}/register && echo restored`,
].join("; ");

export type LinkResult = "skipped" | "ok" | "restored" | "failed";

/** What the last check did, for the log: said once per change, not every tick. */
let last: LinkResult | undefined;

export async function keepWslLink(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  run: typeof capture = capture,
): Promise<LinkResult> {
  if (platform !== "win32" || env.LATTICE_WSL_LINK === "off") return "skipped";
  const list = await run("wsl", ["-l", "-v"], 10_000);
  if (list.code !== 0) return "skipped";
  const distro = parseWslList(list.out).find((l) => l.state === "running");
  if (!distro) return "skipped";
  const res = await run(
    "wsl",
    ["-d", distro.name, "-u", "root", "--", "sh", "-c", LINK_SCRIPT],
    15_000,
  );
  const said = res.out.trim().split(/\s+/).at(-1);
  const result: LinkResult = said === "ok" || said === "restored" ? said : "failed";
  if (result === "restored") {
    console.log(
      `[lattice] Put back WSL's link to Windows programs (through ${distro.name}): a WSL distro that shut down had removed it.`,
    );
  } else if (result === "failed" && last !== "failed") {
    console.error(
      `[lattice] WSL's link to Windows programs is missing and couldn't be put back through ${distro.name}.`,
    );
  }
  last = result;
  return result;
}

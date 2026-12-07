/**
 * A VPN started inside WSL (`sudo openvpn lab.ovpn` in Kali) usually comes up with 1500-byte
 * packets, but WSL's own network carries fewer (often 1350), so the VPN's full-size packets
 * never arrive. Small replies work and anything bigger stalls: a web app's scripts, a
 * download, BBOT's web modules, a screenshot.
 *
 * So while Lattice runs on Windows, the monitor lowers such a VPN's packet size to fit, as
 * root through a running distro. WSL distros share one network, so once covers them all.
 * It lasts until the VPN reconnects (then it is done again), changes no file and starts no
 * distro. LATTICE_WSL_MTU=off turns it off.
 */
import { capture } from "@/lib/scan/locations.server";
import { parseWslList } from "@/lib/scan/osparse";

/** Room for the VPN's own wrapping (OpenVPN over UDP needs up to about 100 bytes). */
export const VPN_ROOM = 120;

/** Run in a running distro, as root: lowers each tun/tap device that is too big for the link. */
export const MTU_SCRIPT = [
  `base=$(ip -o route show default 2>/dev/null | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -n 1)`,
  `case "$base" in ""|tun*|tap*) base=eth0;; esac`,
  `[ -r /sys/class/net/$base/mtu ] || exit 0`,
  `want=$(( $(cat /sys/class/net/$base/mtu) - ${VPN_ROOM} ))`,
  `[ "$want" -ge 576 ] || exit 0`,
  `for d in /sys/class/net/tun* /sys/class/net/tap*; do [ -e "$d/mtu" ] || continue; m=$(cat "$d/mtu"); if [ "$m" -gt "$want" ]; then echo "$want" > "$d/mtu" && echo "lowered \${d##*/} $m $want"; fi; done`,
].join("\n");

export type Lowered = { device: string; from: number; to: number };

/** What the script said it lowered. */
export function parseLowered(out: string): Lowered[] {
  return out.split(/\r?\n/).flatMap((l) => {
    const m = l.trim().match(/^lowered (\S+) (\d+) (\d+)$/);
    return m ? [{ device: m[1], from: Number(m[2]), to: Number(m[3]) }] : [];
  });
}

export async function keepVpnMtu(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  run: typeof capture = capture,
): Promise<Lowered[]> {
  if (platform !== "win32" || env.LATTICE_WSL_MTU === "off") return [];
  const list = await run("wsl", ["-l", "-v"], 10_000);
  if (list.code !== 0) return [];
  const distro = parseWslList(list.out).find((l) => l.state === "running");
  if (!distro) return [];
  const res = await run(
    "wsl",
    ["-d", distro.name, "-u", "root", "--exec", "sh", "-c", MTU_SCRIPT],
    15_000,
  );
  const lowered = parseLowered(res.out);
  for (const l of lowered)
    console.log(
      `[lattice] Lowered ${l.device}'s packet size in WSL from ${l.from} to ${l.to}, so the VPN's bigger replies get through (through ${distro.name}).`,
    );
  return lowered;
}

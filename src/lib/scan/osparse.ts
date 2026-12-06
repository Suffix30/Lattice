/**
 * Readers for the text that other programs print: `wsl -l -v`, VBoxManage and the probe
 * script's output. Nothing here starts a process or touches a file, so each one can be
 * tested against a recorded output (src/lib/scan/fixtures) on any machine.
 */
import { isPrivate, networkOf } from "@/lib/scan/target";
import type {
  LocationDetail,
  LocationNetwork,
  NetworkKind,
  ScanLocation,
  ToolStatus,
} from "@/lib/scan/types";

// ---------------------------------------------------------------- WSL

/** `wsl -l -v`, already decoded to text: the distros other than Docker's own. */
export function parseWslList(text: string): ScanLocation[] {
  const out: ScanLocation[] = [];
  for (const raw of text.split(/\r?\n/).slice(1)) {
    const m = raw.replace(/^\s*\*?\s*/, "").match(/^(\S+)\s+(\S+)\s+\d+\s*$/);
    if (!m || /^docker-desktop/i.test(m[1])) continue;
    out.push({
      id: `wsl:${m[1]}`,
      kind: "wsl",
      name: m[1],
      label: `WSL · ${m[1]}`,
      state: /running/i.test(m[2]) ? "running" : "stopped",
    });
  }
  return out;
}

// ---------------------------------------------------------------- VirtualBox

/** `showvminfo --machinereadable`: `key="value"` or `key=value` lines. */
export function parseMachineReadable(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^"?([^"=]+)"?="?(.*?)"?$/);
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

/** `VBoxManage list vms`: each VM's name and ID. A VM VirtualBox can't read is left out. */
export function parseVmList(text: string): { name: string; uuid: string }[] {
  return [...text.matchAll(/^"(.+)" \{([0-9a-f-]+)\}$/gim)]
    .map((m) => ({ name: m[1], uuid: m[2] }))
    .filter((vm) => vm.name !== "<inaccessible>");
}

/** `VBoxManage list runningvms`: the IDs of the VMs that are on. */
export function parseRunningIds(text: string): Set<string> {
  return new Set([...text.matchAll(/\{([0-9a-f-]+)\}/gi)].map((m) => m[1]));
}

/** A NAT rule that forwards a host port to the guest's SSH port. */
export function natSshRoute(info: Map<string, string>): { host: string; port: number } | null {
  for (const [key, value] of info) {
    if (!/^Forwarding\(\d+\)$/.test(key)) continue;
    const [, proto, hostIp, hostPort, , guestPort] = value.split(",");
    if (proto === "tcp" && guestPort === "22" && hostPort) {
      return {
        host: hostIp && hostIp !== "0.0.0.0" ? hostIp : "127.0.0.1",
        port: Number(hostPort),
      };
    }
  }
  return null;
}

/**
 * `guestproperty get <vm> /VirtualBox/GuestInfo/Net/<n>/V4/IP`: the address the guest reports,
 * unless it is VirtualBox's own NAT range (10.0.2.x), which can't be reached from outside.
 */
export function guestAddress(out: string): string | null {
  const ip = out.match(/Value:\s*(\d+\.\d+\.\d+\.\d+)/)?.[1];
  return ip && !ip.startsWith("10.0.2.") ? ip : null;
}

/** The disk files a VM lists, in order, with doubled backslashes made single. */
export function diskPaths(info: Map<string, string>): string[] {
  const paths: string[] = [];
  for (const [key, value] of info) {
    if (!/^[A-Za-z]+-\d+-\d+$/.test(key) || !/\.(vdi|vmdk|vhdx?)$/i.test(value)) continue;
    paths.push(value.replace(/\\\\/g, "\\"));
  }
  return paths;
}

/** A login name to suggest, from the VM's name and its OS type. */
export function userHintFor(name: string, ostype: string | undefined): string | undefined {
  const lower = `${name} ${ostype ?? ""}`.toLowerCase();
  return lower.includes("kali") ? "kali" : lower.includes("parrot") ? "user" : undefined;
}

// ---------------------------------------------------------------- networks and the probe

const VPN_NAME =
  /^(tun|tap|wg|ppp|ipsec|utun|zt|tailscale)|vpn|wireguard|openvpn|tailscale|zerotier|wintun/i;
const VIRTUAL_NAME =
  /vethernet|wsl|docker|virtualbox|vmware|hyper-v|loopback|^br-|^virbr|^veth|^vboxnet|^vmnet|^lxc|^lxd|^incus|^podman|^cni|^flannel|^cali|^kube|^bridge|^awdl|^llw|^anpi/i;

function kindOf(name: string): NetworkKind {
  if (VPN_NAME.test(name)) return "vpn";
  if (VIRTUAL_NAME.test(name)) return "virtual";
  return "lan";
}

/**
 * Host-side virtual adapters, by MAC prefix: VirtualBox host-only (0a:00:27), VMware host
 * vmnets (00:50:56:c0) and Docker bridges (02:42). Windows often names these "Ethernet 4",
 * so the name alone can't tell them from a real network card. A VM's own card (08:00:27,
 * 00:0c:29) is that machine's real LAN and is not matched.
 */
const HOST_VIRTUAL_MAC = /^(0a:00:27|00:50:56:c0|02:42)/i;

export function toNetwork(
  name: string,
  address: string,
  prefix: number,
  mac?: string,
): LocationNetwork | null {
  if (address.startsWith("127.") || address.startsWith("169.254.") || address === "10.255.255.254")
    return null;
  const kind = mac && HOST_VIRTUAL_MAC.test(mac) ? "virtual" : kindOf(name);
  if (kind === "lan" && !isPrivate(address)) return null;
  const p = Math.max(24, Math.min(32, prefix));
  return { name, address, cidr: `${networkOf(address, p)}/${p}`, kind };
}

export function sortNetworks(list: LocationNetwork[]): LocationNetwork[] {
  const order: Record<NetworkKind, number> = { lan: 0, vpn: 1, virtual: 2 };
  const seen = new Set<string>();
  return list
    .filter((n) => (seen.has(n.name + n.cidr) ? false : (seen.add(n.name + n.cidr), true)))
    .sort((a, b) => order[a.kind] - order[b.kind]);
}

/** What the probe script prints on a Linux location: tools, versions and networks. */
export function parseProbe(out: string): LocationDetail {
  const kv = new Map<string, string>();
  const networks: LocationNetwork[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (!m) continue;
    if (m[1] === "if") {
      const [name, cidr] = m[2].trim().split(/\s+/);
      const [address, prefix] = (cidr ?? "").split("/");
      const net = name && address ? toNetwork(name, address, Number(prefix ?? 24)) : null;
      if (net) networks.push(net);
    } else kv.set(m[1], m[2].trim());
  }
  const nodeMajor = Number(kv.get("nodever")?.match(/^v(\d+)/)?.[1] ?? 0);
  const version = (s: string | undefined) => s?.match(/v?\d+(\.\d+)+\S*/)?.[0];
  const tools: Record<"builtin" | "nmap" | "bbot", ToolStatus> = {
    builtin:
      nodeMajor >= 18
        ? { available: true, version: `Node ${kv.get("nodever")}` }
        : {
            available: false,
            missing: kv.get("node")
              ? `Node ${kv.get("nodever")} is too old; the built-in scanner needs Node 18 or newer here.`
              : "The built-in scanner needs Node.js here. Install it with sudo apt install nodejs (Debian, Ubuntu, Kali) or sudo pacman -S nodejs (Arch).",
          },
    nmap: kv.get("nmap")
      ? { available: true, version: version(kv.get("nmapver")) }
      : {
          available: false,
          missing:
            "Install nmap here with sudo apt install nmap, sudo pacman -S nmap or sudo dnf install nmap.",
        },
    bbot: kv.get("bbot")
      ? { available: true, version: version(kv.get("bbotver")) }
      : { available: false, missing: "Install BBOT here with pipx install bbot." },
  };
  return { ok: true, os: "linux", tools, networks: sortNetworks(networks) };
}

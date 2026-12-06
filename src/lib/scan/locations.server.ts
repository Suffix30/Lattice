/**
 * Scan locations: this computer, each WSL distro, and each VirtualBox VM.
 * Every location gets the same two operations: run a long command (a scan) and
 * capture a short one (a probe). WSL goes through wsl.exe, VMs go through ssh,
 * and nothing is ever passed through a Windows shell string.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { constants as fsConstants, existsSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir, hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { isPrivate, networkOf } from "@/lib/scan/target";
import type {
  HostOs,
  LocationDetail,
  LocationNetwork,
  NetworkKind,
  ScanLocation,
  SshKeyInfo,
  ToolStatus,
} from "@/lib/scan/types";

const LOCATIONS_TTL = 15_000;
const DETAIL_TTL = 2 * 60_000;

export const HOST_OS: HostOs =
  process.platform === "win32"
    ? "windows"
    : process.platform === "linux"
      ? "linux"
      : process.platform === "darwin"
        ? "macos"
        : "other";

type Cache = {
  locations?: { at: number; list: ScanLocation[] };
  details: Map<string, { at: number; detail: LocationDetail }>;
};
const cache: Cache = ((globalThis as { __latticeLocations?: Cache }).__latticeLocations ??= {
  details: new Map(),
});

// ---------------------------------------------------------------- process helpers

export function capture(
  cmd: string,
  args: string[],
  timeoutMs: number,
  stdin?: string,
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, { windowsHide: true });
    } catch (e) {
      resolve({ code: null, out: "", err: e instanceof Error ? e.message : String(e) });
      return;
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout?.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => (err += d.toString("utf8")));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, out, err: err + e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.replace(/\0/g, ""), err: err.replace(/\0/g, "") });
    });
    if (stdin != null) child.stdin?.end(stdin);
    else child.stdin?.end();
  });
}

/** POSIX single-quote one argument for a remote shell. */
export function shq(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Run inside bash on a Linux location (a login shell, so pipx's ~/.local/bin is on PATH).
 * `$1` is the run's marker and `$2` its time limit in seconds. The wrapper prints a line
 * with the marker and its PID, so Stop can signal the real process, then becomes
 * `timeout -s INT <limit>` running the command, under the name `lattice-<marker>`. The
 * time limit then holds at the location even if Lattice is gone, and a scanner left behind
 * can be found by its marker and stopped the next time Lattice starts.
 */
const WRAP = [
  'export PATH="$PATH:$HOME/.local/bin:/usr/local/bin:/usr/local/sbin:/snap/bin"',
  'm=$1; t=$2; shift 2; echo "@lattice-pid-$m $$"',
  'if [ "$t" -gt 0 ] 2>/dev/null && command -v timeout >/dev/null 2>&1; then exec -a "lattice-$m" timeout -s INT -k 30 "$t" "$@"; fi',
  'exec -a "lattice-$m" "$@"',
].join("\n");

/** A run's marker: hex the server made, so it is safe in a pattern and a command line. */
export const MARKER = /^[a-f0-9]{16}$/;

/**
 * Stop whatever still runs under a marker (`lattice-<marker>`): an interrupt to the wrapper's
 * whole process group, then, after ten seconds, a kill. Prints how many were found.
 */
const STOP_MARKED = [
  'm=$1; p=$(pgrep -f "^lattice-$m( |$)" 2>/dev/null)',
  '[ -z "$p" ] && { echo "stopped=0"; exit 0; }',
  'for x in $p; do kill -INT -- "-$x" 2>/dev/null || kill -INT "$x" 2>/dev/null; done',
  'for i in 1 2 3 4 5 6 7 8 9 10; do sleep 1; pgrep -f "^lattice-$m( |$)" >/dev/null 2>&1 || break; done',
  'for x in $(pgrep -f "^lattice-$m( |$)" 2>/dev/null); do kill -KILL -- "-$x" 2>/dev/null || kill -KILL "$x" 2>/dev/null; done',
  'echo "stopped=$(echo $p | wc -w)"',
].join("\n");

/**
 * Windows ships OpenSSH in %SystemRoot%\System32\OpenSSH. Prefer that copy over any other
 * `ssh` on PATH (Git's, Cygwin's), which may not read Windows paths. Elsewhere, use PATH.
 */
function windowsOpenSsh(exe: string): string | null {
  if (process.platform !== "win32") return null;
  const path = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", exe);
  return existsSync(path) ? path : null;
}

function sshBinary(): string {
  return windowsOpenSsh("ssh.exe") ?? "ssh";
}

function sshKeygenBinary(): string {
  return windowsOpenSsh("ssh-keygen.exe") ?? "ssh-keygen";
}

export const SSH_KEY_PATH = join(homedir(), ".ssh", "lattice_ed25519");

export const KNOWN_HOSTS_PATH = join(homedir(), ".ssh", "lattice_known_hosts");

/**
 * The VM connection carries nothing of this computer's: no agent, no X11, no port or tunnel
 * forwarding, no shared connection, no proxy or local command from your own SSH settings, and
 * never a password or keyboard prompt (only Lattice's key, or your default ones). Whatever the
 * VM sends back is read as scan output, never acted on.
 */
export const SSH_SEALED = [
  "-T",
  "-a",
  "-x",
  "-o",
  "ForwardAgent=no",
  "-o",
  "ForwardX11=no",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "Tunnel=no",
  "-o",
  "PermitLocalCommand=no",
  "-o",
  "ProxyCommand=none",
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  "-o",
  "PasswordAuthentication=no",
  "-o",
  "KbdInteractiveAuthentication=no",
  "-o",
  "PreferredAuthentications=publickey",
  "-o",
  "UpdateHostKeys=no",
];

export function sshArgs(loc: ScanLocation, user: string, keyPath = SSH_KEY_PATH): string[] {
  if (!loc.ssh) throw new Error(`${loc.name} has no SSH route.`);
  const args = [
    ...SSH_SEALED,
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=8",
    // Accept a VM's first host key, refuse a changed one. Keys live in Lattice's own file and
    // are filed under the VM's VirtualBox ID, not 127.0.0.1:<port>: several VMs often share a
    // forwarded port, and each must keep its own key without touching ~/.ssh/known_hosts.
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    `UserKnownHostsFile=${KNOWN_HOSTS_PATH}`,
    "-o",
    `HostKeyAlias=lattice-${loc.id.replace(/[^\w.-]/g, "-")}`,
    "-o",
    "ServerAliveInterval=15",
    "-p",
    String(loc.ssh.port),
  ];
  if (existsSync(keyPath)) args.push("-o", "IdentitiesOnly=yes", "-i", keyPath);
  args.push(`${user}@${loc.ssh.host}`, "--");
  return args;
}

export function validUser(user: string | undefined): user is string {
  return Boolean(user && /^[a-z_][a-z0-9_.-]{0,31}$/i.test(user));
}

export type Proc = {
  child: ChildProcess;
  /** The run's marker. */
  marker: string;
  /**
   * Read a line of output: true when it was the wrapper's PID line (not scan output). The
   * marker in it was made for this run, so no scan output can pass for it.
   */
  takePidLine: (line: string) => boolean;
  /** The scanner's process id at its location, once known. */
  pid: () => string | null;
  /** Ask the scanner to stop. Resolves once the request has been delivered. */
  kill: () => Promise<void>;
};

const sleepMs = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Start a long-running command at a location. `stdin` is written and closed. `limitSec`, when
 * set, is enforced at the location itself (`timeout -s INT`), not only by Lattice's timer.
 */
export function launchAt(
  loc: ScanLocation,
  cmd: string,
  args: string[],
  opts: { sshUser?: string; stdin?: string; marker: string; limitSec?: number },
): Proc {
  if (!MARKER.test(opts.marker)) throw new Error("A run needs a marker Lattice made.");
  const marker = opts.marker;
  const limit = String(Math.max(0, Math.round(opts.limitSec ?? 0)));
  const wrapped = ["bash", marker, limit, cmd, ...args];
  let pid: string | null = null;
  let child: ChildProcess;
  let kill: () => Promise<void>;

  if (loc.kind === "local" && process.platform === "win32") {
    // Windows has no bash here; the built-in scanner is the only thing that runs directly,
    // and it keeps its own time limit.
    child = spawn(cmd, args, { windowsHide: true });
    pid = child.pid ? String(child.pid) : null;
    kill = async () => {
      child.kill("SIGINT");
    };
  } else if (loc.kind === "local") {
    child = spawn("bash", ["-c", WRAP, ...wrapped], { windowsHide: true });
    kill = async () => {
      child.kill("SIGINT");
    };
  } else if (loc.kind === "wsl") {
    child = spawn("wsl", ["-d", loc.name, "--cd", "~", "-e", "bash", "-lc", WRAP, ...wrapped], {
      windowsHide: true,
    });
    kill = async () => {
      if (pid) await capture("wsl", ["-d", loc.name, "-e", "kill", "-INT", pid], 15_000);
      else await stopMarked(loc, marker);
      await sleepMs(5000);
      child.kill();
    };
  } else {
    if (!validUser(opts.sshUser)) throw new Error("Enter the VM's login name first.");
    const user = opts.sshUser;
    const remote = ["bash", "-lc", WRAP, ...wrapped].map(shq).join(" ");
    child = spawn(sshBinary(), [...sshArgs(loc, user), remote], { windowsHide: true });
    kill = async () => {
      if (pid) await capture(sshBinary(), [...sshArgs(loc, user), `kill -INT ${pid}`], 15_000);
      else await stopMarked(loc, marker, user);
      await sleepMs(5000);
      child.kill();
    };
  }
  if (opts.stdin != null) child.stdin?.end(opts.stdin);
  else child.stdin?.end();
  const pidLine = new RegExp(`^@lattice-pid-${marker} (\\d+)$`);
  return {
    child,
    marker,
    takePidLine: (line) => {
      if (pid && loc.kind === "local" && process.platform === "win32") return false;
      const m = line.trim().match(pidLine);
      if (!m) return false;
      pid = m[1];
      return true;
    },
    pid: () => pid,
    kill,
  };
}

/**
 * Stop a scanner Lattice started under `marker` and lost track of (Lattice was killed or
 * restarted). `pid` is only used where there is no marker to search by (the built-in scanner
 * on Windows), and only when that process's command line carries the marker. A location that
 * is turned off has nothing running, and is not started to find out. Returns how many
 * processes were stopped.
 */
export async function stopMarked(
  loc: ScanLocation,
  marker: string,
  sshUser?: string,
  pid?: string,
): Promise<number> {
  if (!MARKER.test(marker)) return 0;
  const count = (out: string) => Number(out.match(/stopped=(\d+)/)?.[1] ?? 0);
  if (loc.kind === "wsl") {
    if (loc.state !== "running") return 0;
    const res = await capture(
      "wsl",
      ["-d", loc.name, "-e", "bash", "-c", STOP_MARKED, "bash", marker],
      30_000,
    );
    return count(res.out);
  }
  if (loc.kind === "vbox") {
    if (loc.state !== "running" || !validUser(sshUser)) return 0;
    const res = await capture(
      sshBinary(),
      [...sshArgs(loc, sshUser), ["bash", "-c", STOP_MARKED, "bash", marker].map(shq).join(" ")],
      30_000,
    );
    return count(res.out);
  }
  if (process.platform !== "win32") {
    const res = await capture("bash", ["-c", STOP_MARKED, "bash", marker], 30_000);
    return count(res.out);
  }
  if (!pid || !/^\d+$/.test(pid)) return 0;
  // Only a process whose command line carries this run's marker is ours to stop.
  const res = await capture(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p -and $p.CommandLine -like '*${marker}*') { Stop-Process -Id ${pid} -Force; 'stopped=1' } else { 'stopped=0' }`,
    ],
    30_000,
  );
  return count(res.out);
}

/** Run a short bash script at a Linux location (WSL or VM). */
function probeAt(loc: ScanLocation, script: string, sshUser?: string, timeoutMs = 60_000) {
  if (loc.kind === "wsl")
    return capture("wsl", ["-d", loc.name, "-e", "bash", "-lc", script], timeoutMs);
  if (loc.kind === "vbox") {
    if (!validUser(sshUser)) throw new Error("Enter the VM's login name first.");
    return capture(sshBinary(), [...sshArgs(loc, sshUser), `bash -lc ${shq(script)}`], timeoutMs);
  }
  throw new Error("probeAt is for WSL and VM locations.");
}

// ---------------------------------------------------------------- discovery

function vboxManage(): string | null {
  if (process.platform === "win32") {
    // VirtualBox's installer sets VBOX_MSI_INSTALL_PATH; fall back to its default folder.
    const dirs = [
      process.env.VBOX_MSI_INSTALL_PATH,
      join(process.env.ProgramFiles ?? "C:\\Program Files", "Oracle", "VirtualBox"),
    ];
    for (const dir of dirs) {
      if (!dir) continue;
      const exe = join(dir, "VBoxManage.exe");
      if (existsSync(exe)) return exe;
    }
    return null;
  }
  for (const p of [
    "/usr/bin/VBoxManage",
    "/usr/local/bin/VBoxManage",
    "/Applications/VirtualBox.app/Contents/MacOS/VBoxManage",
  ]) {
    if (existsSync(p)) return p;
  }
  return null;
}

async function wslLocations(): Promise<ScanLocation[]> {
  if (process.platform !== "win32") return [];
  const res = await capture("wsl", ["-l", "-v"], 10_000);
  if (res.code !== 0) return [];
  const out: ScanLocation[] = [];
  for (const raw of res.out.split(/\r?\n/).slice(1)) {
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

function parseMachineReadable(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^"?([^"=]+)"?="?(.*?)"?$/);
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

async function vboxLocations(): Promise<ScanLocation[]> {
  const exe = vboxManage();
  if (!exe) return [];
  const [all, running] = await Promise.all([
    capture(exe, ["list", "vms"], 15_000),
    capture(exe, ["list", "runningvms"], 15_000),
  ]);
  const runningIds = new Set([...running.out.matchAll(/\{([0-9a-f-]+)\}/gi)].map((m) => m[1]));
  const vms = [...all.out.matchAll(/^"(.+)" \{([0-9a-f-]+)\}$/gim)]
    .map((m) => ({ name: m[1], uuid: m[2] }))
    .filter((vm) => vm.name !== "<inaccessible>");

  return Promise.all(
    vms.map(async (vm): Promise<ScanLocation> => {
      const isRunning = runningIds.has(vm.uuid);
      const info = parseMachineReadable(
        (await capture(exe, ["showvminfo", vm.uuid, "--machinereadable"], 15_000)).out,
      );
      // 1. A NAT rule that forwards a host port to the guest's SSH port.
      let ssh: ScanLocation["ssh"] = null;
      for (const [key, value] of info) {
        if (!/^Forwarding\(\d+\)$/.test(key)) continue;
        const [, proto, hostIp, hostPort, , guestPort] = value.split(",");
        if (proto === "tcp" && guestPort === "22" && hostPort) {
          ssh = {
            host: hostIp && hostIp !== "0.0.0.0" ? hostIp : "127.0.0.1",
            port: Number(hostPort),
          };
          break;
        }
      }
      // 2. Otherwise a host-only or bridged address the guest reports (needs Guest Additions).
      if (!ssh && isRunning) {
        for (let i = 0; i < 4 && !ssh; i++) {
          const prop = await capture(
            exe,
            ["guestproperty", "get", vm.uuid, `/VirtualBox/GuestInfo/Net/${i}/V4/IP`],
            10_000,
          );
          const ip = prop.out.match(/Value:\s*(\d+\.\d+\.\d+\.\d+)/)?.[1];
          if (ip && !ip.startsWith("10.0.2.")) ssh = { host: ip, port: 22 };
        }
      }
      // A VM whose disk file is gone can't boot; say so before anyone presses Start.
      let problem: string | undefined;
      for (const [key, value] of info) {
        if (!/^[A-Za-z]+-\d+-\d+$/.test(key) || !/\.(vdi|vmdk|vhdx?)$/i.test(value)) continue;
        const disk = value.replace(/\\\\/g, "\\");
        if (!existsSync(disk)) {
          problem = `${vm.name}'s disk file is missing (${disk}). Restore that file, or attach another disk to the VM in VirtualBox, then look again.`;
          break;
        }
      }
      const lower = `${vm.name} ${info.get("ostype") ?? ""}`.toLowerCase();
      return {
        id: `vbox:${vm.uuid}`,
        kind: "vbox",
        name: vm.name,
        label: `VM · ${vm.name}`,
        state: isRunning ? "running" : "stopped",
        ssh,
        userHint: lower.includes("kali") ? "kali" : lower.includes("parrot") ? "user" : undefined,
        problem,
      };
    }),
  );
}

function localLocation(): ScanLocation {
  const os =
    HOST_OS === "windows"
      ? "Windows"
      : HOST_OS === "macos"
        ? "macOS"
        : HOST_OS === "linux"
          ? "Linux"
          : hostname();
  return {
    id: "local",
    kind: "local",
    name: hostname(),
    label: `This PC · ${os}`,
    state: "running",
  };
}

export async function listLocations(force = false): Promise<ScanLocation[]> {
  if (!force && cache.locations && Date.now() - cache.locations.at < LOCATIONS_TTL)
    return cache.locations.list;
  const [wsl, vbox] = await Promise.all([wslLocations(), vboxLocations()]);
  const list = [localLocation(), ...wsl, ...vbox];
  cache.locations = { at: Date.now(), list };
  return list;
}

export async function findLocation(id: string): Promise<ScanLocation> {
  const hit =
    (await listLocations()).find((l) => l.id === id) ??
    (await listLocations(true)).find((l) => l.id === id);
  if (!hit) throw new Error("That location is no longer available. Look again.");
  return hit;
}

/** Start a stopped WSL distro or VirtualBox VM (headless). */
export async function startLocation(id: string): Promise<void> {
  const loc = await findLocation(id);
  if (loc.kind === "wsl") {
    const res = await capture("wsl", ["-d", loc.name, "-e", "true"], 90_000);
    if (res.code !== 0)
      throw new Error(`WSL could not start ${loc.name}. ${res.err.trim()}`.trim());
  } else if (loc.kind === "vbox") {
    const exe = vboxManage();
    if (!exe) throw new Error("VirtualBox's VBoxManage was not found.");
    const res = await capture(
      exe,
      ["startvm", loc.id.slice("vbox:".length), "--type", "headless"],
      90_000,
    );
    if (res.code !== 0) {
      const missing = res.err.match(/Could not open the medium '([^']+)'/)?.[1];
      throw new Error(
        missing
          ? `VirtualBox could not start ${loc.name}: its disk file is missing (${missing}).`
          : `VirtualBox could not start ${loc.name}. ${res.err.trim().split(/\r?\n/)[0] ?? ""}`.trim(),
      );
    }
  }
  cache.locations = undefined;
  cache.details.delete(id);
}

// ---------------------------------------------------------------- what a location can do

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

function toNetwork(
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

function sortNetworks(list: LocationNetwork[]): LocationNetwork[] {
  const order: Record<NetworkKind, number> = { lan: 0, vpn: 1, virtual: 2 };
  const seen = new Set<string>();
  return list
    .filter((n) => (seen.has(n.name + n.cidr) ? false : (seen.add(n.name + n.cidr), true)))
    .sort((a, b) => order[a.kind] - order[b.kind]);
}

function localNetworks(): LocationNetwork[] {
  const out: LocationNetwork[] = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      const net = toNetwork(name, a.address, Number(a.cidr?.split("/")[1] ?? 24), a.mac);
      if (net) out.push(net);
    }
  }
  return sortNetworks(out);
}

export async function findLocalTool(name: string): Promise<string | null> {
  const probe =
    process.platform === "win32"
      ? await capture("where", [name], 5000)
      : await capture("sh", ["-c", `command -v ${name}`], 5000);
  const found = probe.code === 0 ? probe.out.split(/\r?\n/)[0]?.trim() : "";
  if (found) return found;
  if (process.platform === "win32") return null;
  // Started from an IDE or a desktop launcher, Lattice may miss the login shell's PATH.
  for (const dir of [
    join(homedir(), ".local", "bin"),
    "/usr/local/bin",
    "/usr/local/sbin",
    "/usr/bin",
    "/snap/bin",
    "/opt/homebrew/bin",
    "/opt/local/bin",
  ]) {
    try {
      await access(join(dir, name), fsConstants.X_OK);
      return join(dir, name);
    } catch {
      // Not here.
    }
  }
  return null;
}

async function versionOfLocal(cmd: string): Promise<string | undefined> {
  const res = await capture(cmd, ["--version"], 30_000);
  return (res.out + res.err).match(/v?\d+(\.\d+)+\S*/)?.[0];
}

/** Does this WSL distro have nmap / bbot? (Quick: presence only, plus nmap's fast version.) */
const WSL_TOOL_PROBE = [
  'export PATH="$PATH:$HOME/.local/bin:/usr/local/bin:/usr/local/sbin:/snap/bin"',
  'for t in nmap bbot; do printf "%s=%s\\n" "$t" "$(command -v "$t" 2>/dev/null)"; done',
  'command -v nmap >/dev/null 2>&1 && printf "nmapver=%s\\n" "$(nmap --version 2>/dev/null | head -1)"',
  "true",
].join("\n");

/**
 * On Windows, which running WSL distro can run nmap / BBOT. The first running distro that has a
 * tool wins. Used so "This PC" can run those Linux-only tools through WSL (over WSL's NAT).
 */
async function wslToolProviders(): Promise<
  Partial<Record<"nmap" | "bbot", { distro: string; version?: string }>>
> {
  const out: Partial<Record<"nmap" | "bbot", { distro: string; version?: string }>> = {};
  if (process.platform !== "win32") return out;
  const distros = (await listLocations()).filter((l) => l.kind === "wsl" && l.state === "running");
  const probes = await Promise.all(
    distros.map(async (d) => {
      const res = await capture("wsl", ["-d", d.name, "-e", "bash", "-lc", WSL_TOOL_PROBE], 30_000);
      return { distro: d.name, out: res.code === 0 ? res.out : "" };
    }),
  );
  const version = (s: string | undefined) => s?.match(/v?\d+(\.\d+)+\S*/)?.[0];
  for (const { distro, out: text } of probes) {
    const kv = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^(\w+)=(.*)$/);
      if (m) kv.set(m[1], m[2].trim());
    }
    if (kv.get("nmap") && !out.nmap) out.nmap = { distro, version: version(kv.get("nmapver")) };
    if (kv.get("bbot") && !out.bbot) out.bbot = { distro };
  }
  return out;
}

/** One script answers "which tools, which versions, which networks" on a Linux location. */
const PROBE = [
  'export PATH="$PATH:$HOME/.local/bin:/usr/local/bin:/usr/local/sbin:/snap/bin"',
  'for t in nmap bbot node; do printf "%s=%s\\n" "$t" "$(command -v "$t" 2>/dev/null)"; done',
  'printf "nodever=%s\\n" "$(node -v 2>/dev/null)"',
  'command -v nmap >/dev/null 2>&1 && printf "nmapver=%s\\n" "$(nmap --version 2>/dev/null | head -1)"',
  'command -v bbot >/dev/null 2>&1 && printf "bbotver=%s\\n" "$(bbot --version 2>/dev/null | tail -1)"',
  'ip -o -4 addr show 2>/dev/null | while read -r _ name _ cidr _; do printf "if=%s %s\\n" "$name" "$cidr"; done',
  "true",
].join("\n");

function parseProbe(out: string): LocationDetail {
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

function classifySshFailure(text: string, loc: ScanLocation): LocationDetail {
  const t = text.toLowerCase();
  if (t.includes("permission denied") || t.includes("too many authentication failures")) {
    return {
      ok: false,
      needs: "ssh-key",
      reason: `${loc.name} refused Lattice's login. Add Lattice's key to the VM once.`,
    };
  }
  if (
    t.includes("host key verification failed") ||
    t.includes("remote host identification has changed")
  ) {
    return {
      ok: false,
      needs: "error",
      reason: `${loc.name}'s SSH host key changed since Lattice last connected. If you rebuilt or replaced the VM, remove the lines starting with lattice-${loc.id.replace(/[^\w.-]/g, "-")} from ${KNOWN_HOSTS_PATH} and try again.`,
    };
  }
  if (
    t.includes("refused") ||
    t.includes("timed out") ||
    t.includes("closed") ||
    t.includes("reset") ||
    t.includes("banner")
  ) {
    return {
      ok: false,
      needs: "ssh-down",
      reason: `${loc.name} isn't answering on SSH yet. It may still be booting, or its SSH service is off.`,
    };
  }
  return {
    ok: false,
    needs: "error",
    reason:
      text.trim().split(/\r?\n/).slice(-2).join(" ") || `Lattice could not reach ${loc.name}.`,
  };
}

export async function locationDetail(
  id: string,
  sshUser?: string,
  force = false,
): Promise<LocationDetail> {
  const key = `${id}|${sshUser ?? ""}`;
  const hit = cache.details.get(key);
  if (!force && hit && Date.now() - hit.at < DETAIL_TTL) return hit.detail;

  const loc = await findLocation(id);
  let detail: LocationDetail;
  if (loc.kind === "local") {
    const [nmap, bbot] = await Promise.all([
      findLocalTool("nmap"),
      process.platform === "win32" ? null : findLocalTool("bbot"),
    ]);
    const [nmapVer, bbotVer] = await Promise.all([
      nmap ? versionOfLocal(nmap) : undefined,
      bbot ? versionOfLocal(bbot) : undefined,
    ]);
    // On Windows, nmap and BBOT have no native build. If a running WSL distro has them,
    // "This PC" can still run them through WSL (which reaches this PC's network over NAT).
    const viaWsl = HOST_OS === "windows" && (!nmap || !bbot) ? await wslToolProviders() : undefined;
    const nmapTool: ToolStatus = nmap
      ? { available: true, version: nmapVer }
      : viaWsl?.nmap
        ? { available: true, version: viaWsl.nmap.version, via: viaWsl.nmap.distro }
        : {
            available: false,
            missing:
              HOST_OS === "windows"
                ? "nmap has no native Windows build. Install it inside a WSL distro (sudo apt install nmap), or use a VM that has it."
                : HOST_OS === "macos"
                  ? "Install nmap with brew install nmap."
                  : "Install nmap with sudo apt install nmap, sudo pacman -S nmap or sudo dnf install nmap.",
          };
    const bbotTool: ToolStatus = bbot
      ? { available: true, version: bbotVer }
      : viaWsl?.bbot
        ? { available: true, via: viaWsl.bbot.distro }
        : {
            available: false,
            missing:
              HOST_OS === "windows"
                ? "BBOT has no native Windows build. Install it inside a WSL distro (pipx install bbot), or use a VM that has it."
                : "Install BBOT with pipx install bbot.",
          };
    detail = {
      ok: true,
      os: HOST_OS,
      tools: {
        builtin: { available: true, version: `Node ${process.version}` },
        nmap: nmapTool,
        bbot: bbotTool,
      },
      networks: localNetworks(),
    };
  } else if (loc.problem) {
    detail = { ok: false, needs: "error", reason: loc.problem };
  } else if (loc.kind === "vbox" && loc.state !== "running") {
    detail = { ok: false, needs: "start", reason: `${loc.name} is turned off.` };
  } else if (loc.kind === "vbox" && !loc.ssh) {
    detail = {
      ok: false,
      needs: "ssh-route",
      reason: `Lattice can't find a way into ${loc.name}. In VirtualBox, add a NAT port-forwarding rule from a host port (such as 2222) to guest port 22, or give the VM a host-only adapter.`,
    };
  } else if (loc.kind === "vbox" && !validUser(sshUser)) {
    detail = { ok: false, needs: "user", reason: `Enter the login name you use in ${loc.name}.` };
  } else {
    const res = await probeAt(loc, PROBE, sshUser, loc.kind === "wsl" ? 120_000 : 45_000);
    if (res.code === 0 && /(^|\n)node=/.test(res.out)) detail = parseProbe(res.out);
    else if (loc.kind === "vbox") detail = classifySshFailure(res.err || res.out, loc);
    else
      detail = {
        ok: false,
        needs: "error",
        reason: `WSL couldn't run commands in ${loc.name}. ${res.err.trim()}`.trim(),
      };
  }
  // Don't remember failures; the person is usually fixing them right now.
  if (detail.ok) cache.details.set(key, { at: Date.now(), detail });
  else cache.details.delete(key);
  return detail;
}

// ---------------------------------------------------------------- Lattice's SSH key

export async function sshKeyInfo(create: boolean): Promise<SshKeyInfo> {
  const pubPath = `${SSH_KEY_PATH}.pub`;
  if (!existsSync(pubPath) && create) {
    const res = await capture(
      sshKeygenBinary(),
      ["-q", "-t", "ed25519", "-N", "", "-C", `lattice@${hostname()}`, "-f", SSH_KEY_PATH],
      30_000,
    );
    if (res.code !== 0)
      throw new Error(`ssh-keygen could not create a key. ${res.err.trim()}`.trim());
  }
  if (!existsSync(pubPath)) return { exists: false, path: SSH_KEY_PATH };
  const publicKey = (await readFile(pubPath, "utf8")).trim();
  return { exists: true, publicKey, path: SSH_KEY_PATH };
}

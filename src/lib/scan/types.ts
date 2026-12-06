import type { ProgramRules } from "@/lib/scan/program";

export type Engine = "builtin" | "nmap" | "bbot";

export type ToolStatus = {
  available: boolean;
  version?: string;
  /** Why it isn't available, when Lattice knows. */
  missing?: string;
  /**
   * For "This PC" on Windows: the WSL distro this tool actually lives in and runs through.
   * nmap and BBOT have no native Windows build, so Lattice runs them inside WSL, which can
   * still reach this PC's network over WSL's NAT.
   */
  via?: string;
};

export type HostOs = "windows" | "linux" | "macos" | "other";

/** Where a scan runs: this computer, a WSL distro, or a VirtualBox VM reached over SSH. */
export type LocationKind = "local" | "wsl" | "vbox";

export type ScanLocation = {
  /** "local", "wsl:<distro>" or "vbox:<uuid>". */
  id: string;
  kind: LocationKind;
  name: string;
  /** Short label for chips and map titles, for example "WSL · kali-linux". */
  label: string;
  state: "running" | "stopped";
  /** VMs: where Lattice connects for SSH, found from the VM's settings. */
  ssh?: { host: string; port: number } | null;
  /** VMs: a guess at the login name from the VM's name (kali → kali). */
  userHint?: string;
  /** Why this location can't start at all, such as a VM whose disk file is gone. */
  problem?: string;
};

export type NetworkKind = "lan" | "vpn" | "virtual";

export type LocationNetwork = {
  name: string;
  address: string;
  cidr: string;
  kind: NetworkKind;
};

/** What a location can do right now, or why Lattice can't use it yet. */
export type LocationDetail =
  | {
      ok: true;
      os: HostOs;
      tools: Record<Engine, ToolStatus>;
      networks: LocationNetwork[];
    }
  | {
      ok: false;
      /** What the person can do about it. */
      needs: "start" | "user" | "ssh-key" | "ssh-down" | "ssh-route" | "error";
      reason: string;
    };

export type RunnerInfo =
  | { enabled: false; reason: string }
  | {
      enabled: true;
      /** The OS Lattice's own server runs on. */
      os: HostOs;
      locations: ScanLocation[];
      /** Scans still running or recently finished, so a reloaded page can pick them back up. */
      jobs: JobView[];
      /** Watch runs going now: shown as one line, never drawn or saved by the page. */
      watchRuns: WatchRunView[];
      /** Lattice was started with a scope file (LATTICE_SCOPE): hand scans stay inside it. */
      scopeLock: boolean;
    };

export type WatchRunView = { location: string; watch: string; startedAt: number };

export type SshKeyInfo = { exists: boolean; publicKey?: string; path: string };

export const NMAP_PROFILES = {
  quick: { label: "Quick (top 100 ports)", args: ["-T4", "-F"] },
  services: {
    label: "Services (top 200 + versions)",
    args: ["-T4", "-sV", "--version-light", "--top-ports", "200"],
  },
  certs: {
    label: "Certificates and page titles (services + ssl-cert, http-title)",
    args: [
      "-T4",
      "-sV",
      "--version-light",
      "--top-ports",
      "200",
      "--script",
      "ssl-cert,http-title",
    ],
  },
} as const;
export type NmapProfile = keyof typeof NMAP_PROFILES;

/** Slower than the profiles' own -T4, for a program with a rate limit. */
export const NMAP_TIMING = {
  normal: { label: "Normal (T3)", flag: "-T3" },
  polite: { label: "Polite (T2, slower)", flag: "-T2" },
} as const;
export type NmapTiming = keyof typeof NMAP_TIMING;

export const BBOT_PRESETS = {
  "subdomain-enum": { label: "Subdomains", presets: ["subdomain-enum"] },
  "web-basic": { label: "Web basics", presets: ["web-basic"] },
  both: { label: "Subdomains + web", presets: ["subdomain-enum", "web-basic"] },
} as const;
export type BbotPreset = keyof typeof BBOT_PRESETS;

export type StartInput = {
  location: string;
  /** Login name for a VM location. */
  sshUser?: string;
  engine: Engine;
  target: string;
  authorized: boolean;
  nmapProfile?: NmapProfile;
  bbotPreset?: BbotPreset;
  /** nmap: ports to scan instead of the profile's, such as "22,80,8000-8100". */
  ports?: string;
  /** nmap: a slower timing than the profile's own. */
  timing?: NmapTiming;
  /** Addresses, ranges (nmap, built-in) or names (BBOT) to leave alone, as typed. */
  skip?: string;
  /** Only scan through this network interface (a VPN). */
  iface?: string;
  /** Started by the Run panel's Monitor timer, not by a click: for the run log. */
  auto?: boolean;
  /** The program's rate and header (see program.ts). */
  program?: ProgramRules;
  /** The set's scope rules as typed in the page: the scan must stay inside them. */
  scopeRules?: string;
};

/** What the Run panel shows under Start: the command, and what the scope file says. */
export type StartPreview =
  | {
      ok: true;
      /** The command as Lattice will run it, and where. */
      command: string;
      where: string;
      scope: ScopeNote;
      /** The page's scope rule that covers the target, and what a tool can't do of the rules. */
      notes: string[];
    }
  | { ok: false; reason: string; scope: ScopeNote };

/** Whether the scope file (LATTICE_SCOPE) decides this target. */
export type ScopeNote =
  | { lock: false }
  | { lock: true; covered: true; rule: string }
  | { lock: true; covered: false; refused: boolean; reason: string };

/** One scan Lattice started, kept in the run log. */
export type RunLogEntry = {
  id: string;
  startedAt: number;
  endedAt?: number;
  /** You, the Run panel's Monitor timer, a scan watch, or an AI tool (docs/ai.md). */
  by: "you" | "monitor" | "watch" | "ai";
  watch?: string;
  engine: Engine;
  command: string;
  location: string;
  /** The networks the scan could leave from, and the one it was pinned to, if any. */
  from: string;
  target: string;
  /** "interrupted" is a scan Lattice never saw end (it was stopped or crashed). */
  result: "running" | "done" | "failed" | "stopped" | "interrupted";
  reason?: string;
  events?: number;
};

export type JobState = "running" | "done" | "failed" | "stopped";

export type JobView = {
  id: string;
  location: string;
  locationLabel: string;
  engine: Engine;
  target: string;
  state: JobState;
  startedAt: number;
  endedAt?: number;
  /** 0–1 when the engine reports progress. */
  progress?: number;
  events: number;
  log: string[];
  error?: string;
  /**
   * Raw output in the engine's own format: all of it once the job is not running, or,
   * when the request named an offset, only what came after it.
   */
  output?: string;
  /** Characters of output so far: the offset to ask for next. */
  outputSize?: number;
  /** The nmap profile or BBOT preset the scan ran with. */
  profile?: string;
  /** Finished, but not the whole picture: the scanner exited with an error or output was cut. */
  partial?: boolean;
  format: "bbot" | "nmap";
  /** Started from the Run panel, or by a watch on its own. */
  origin?: "hand" | "watch";
  /** The watch that started it, and its name. */
  watchId?: string;
  watchName?: string;
  /** For This PC on Windows: the WSL distro the tool ran through. */
  via?: string;
};

/** A piece of a file another program is still writing, read from a byte offset. */
export type FileTail = {
  /** Whole lines from the offset on; a last line still being written is left for next time. */
  text: string;
  /** Where to read from next time. */
  offset: number;
  /** The file's size now, in bytes. */
  size: number;
  /** The file got shorter than the offset, so it was replaced: start over from the top. */
  reset: boolean;
  /** Pass back next time: the read stopped inside one very long line, which will be skipped. */
  skip: boolean;
  /** This read was as big as one read gets, so more is waiting: ask again right away. */
  more: boolean;
};

/** One BBOT scan found in BBOT's own scans folder, offered by Follow's "Recent scans". */
export type RecentScan = {
  /** The scan's folder name (BBOT names a scan after itself). */
  name: string;
  /** The scan's output.json, as the location sees it. */
  path: string;
  size: number;
  /** Milliseconds. */
  mtime: number;
};

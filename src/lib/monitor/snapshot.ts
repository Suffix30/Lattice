/**
 * Point-in-time snapshots of a scan, and the diff between two of them — the heart of
 * monitoring. A snapshot is hosts → ports, services, web origins and findings, derived from
 * a drawn graph, small enough to keep a history of in the browser. Nothing leaves the machine.
 */
import { dict, own } from "@/lib/dict";
import { hostRows, severityRank, type HostMarks } from "@/lib/graph/hosttable";
import type { GraphData } from "@/lib/graph/types";
import { riskyPort } from "@/lib/graph/worthalook";

export type HostState = {
  label: string;
  ports: number[];
  /** Best-effort service/tech seen on a port, e.g. 22 → "OpenSSH". */
  services: Record<number, string>;
  /**
   * Findings as `SEVERITY|title`, and web origins. Missing in runs saved before Lattice kept
   * them: such a run is never said to have had no findings.
   */
  findings?: string[];
  web?: string[];
  /**
   * What variant hunting compares (variants.ts): the fingerprints of its sites and its page
   * titles. Kept on a history's newest run only, so a long history stays small.
   */
  marks?: HostMarks;
  titles?: string[];
};

export type Snapshot = {
  /** The history this run belongs to: what was scanned, with what, and from where. */
  target: string;
  at: number;
  kicker?: string;
  /** The run this came from (a scan job, or a file's own scan id), so one run is kept once. */
  run?: string;
  hosts: Record<string, HostState>;
};

/** Hosts → ports → services, from the host table (see hosttable.ts). */
export function snapshotFromGraph(graph: GraphData, target: string, kicker?: string): Snapshot {
  // A host can be named anything, `constructor` and `__proto__` included.
  const hosts = dict<HostState>();
  for (const r of hostRows(graph)) {
    hosts[r.address] = {
      label: r.label,
      ports: r.ports,
      services: r.services,
      findings: [...new Set(r.findings.map((f) => `${f.severity}|${f.title}`))],
      web: r.web,
      ...(r.marks ? { marks: r.marks } : {}),
      ...(r.titles.length ? { titles: r.titles.slice(0, 4).map((t) => t.slice(0, 200)) } : {}),
    };
  }
  return { target, at: Date.now(), kicker, hosts };
}

/** A run without what only the newest run of a history keeps (see HostState). */
export function withoutPrints(snap: Snapshot): Snapshot {
  let changed = false;
  const hosts = dict<HostState>();
  for (const [addr, h] of Object.entries(snap.hosts)) {
    if (h.marks || h.titles) {
      const { marks: _m, titles: _t, ...rest } = h;
      hosts[addr] = rest;
      changed = true;
    } else hosts[addr] = h;
  }
  return changed ? { ...snap, hosts } : snap;
}

export type ChangedFinding = { severity: string; title: string };

export type HostChange = {
  address: string;
  label: string;
  status: "new" | "gone" | "changed";
  newPorts: number[];
  closedPorts: number[];
  newServices: Array<{ port: number; service: string }>;
  /** Findings not in the run before, most severe first. */
  newFindings: ChangedFinding[];
  newWeb: string[];
};

export type SnapshotDiff = {
  hasPrev: boolean;
  newHosts: HostChange[];
  goneHosts: HostChange[];
  changedHosts: HostChange[];
  counts: {
    newHosts: number;
    goneHosts: number;
    newPorts: number;
    closedPorts: number;
    newFindings: number;
    /** Of the new findings, how many are high or critical. */
    highFindings: number;
    newWeb: number;
  };
};

const isHigh = (severity: string) => severity === "CRITICAL" || severity === "HIGH";

function readFinding(key: string): ChangedFinding {
  const at = key.indexOf("|");
  return at < 0
    ? { severity: "INFO", title: key }
    : { severity: key.slice(0, at), title: key.slice(at + 1) };
}

/** Most severe first, then by title. */
export function bySeverity(a: ChangedFinding, b: ChangedFinding): number {
  return severityRank(a.severity) - severityRank(b.severity) || a.title.localeCompare(b.title);
}

/** Add a host change's findings and web origins to the counts. */
function countExtras(counts: SnapshotDiff["counts"], h: HostChange) {
  counts.newFindings += h.newFindings.length;
  counts.highFindings += h.newFindings.filter((f) => isHigh(f.severity)).length;
  counts.newWeb += h.newWeb.length;
}

/** What changed from `prev` to `next`. With no `prev`, everything is reported as the baseline. */
export function diffSnapshots(prev: Snapshot | null, next: Snapshot): SnapshotDiff {
  const newHosts: HostChange[] = [];
  const goneHosts: HostChange[] = [];
  const changedHosts: HostChange[] = [];
  const counts = {
    newHosts: 0,
    goneHosts: 0,
    newPorts: 0,
    closedPorts: 0,
    newFindings: 0,
    highFindings: 0,
    newWeb: 0,
  };

  // Snapshots read back from storage are plain objects: only a host they list themselves counts.
  const prevHosts = prev?.hosts ?? dict<HostState>();
  for (const [addr, h] of Object.entries(next.hosts)) {
    const before = own(prevHosts, addr);
    if (!before) {
      const change: HostChange = {
        address: addr,
        label: h.label,
        status: "new",
        newPorts: h.ports,
        closedPorts: [],
        newServices: h.ports
          .filter((p) => h.services[p])
          .map((p) => ({ port: p, service: h.services[p] })),
        newFindings: (h.findings ?? []).map(readFinding).sort(bySeverity),
        newWeb: h.web ?? [],
      };
      newHosts.push(change);
      counts.newHosts += 1;
      counts.newPorts += h.ports.length;
      countExtras(counts, change);
      continue;
    }
    const newPorts = h.ports.filter((p) => !before.ports.includes(p));
    const closedPorts = before.ports.filter((p) => !h.ports.includes(p));
    const newServices: Array<{ port: number; service: string }> = [];
    for (const p of h.ports) {
      if (h.services[p] && h.services[p] !== before.services[p]) {
        newServices.push({ port: p, service: h.services[p] });
      }
    }
    // A run saved before findings and web origins were kept can't say what is new in them.
    const newFindings =
      h.findings && before.findings
        ? h.findings
            .filter((f) => !before.findings!.includes(f))
            .map(readFinding)
            .sort(bySeverity)
        : [];
    const newWeb = h.web && before.web ? h.web.filter((u) => !before.web!.includes(u)) : [];
    if (
      newPorts.length ||
      closedPorts.length ||
      newServices.length ||
      newFindings.length ||
      newWeb.length
    ) {
      const change: HostChange = {
        address: addr,
        label: h.label,
        status: "changed",
        newPorts,
        closedPorts,
        newServices,
        newFindings,
        newWeb,
      };
      changedHosts.push(change);
      counts.newPorts += newPorts.length;
      counts.closedPorts += closedPorts.length;
      countExtras(counts, change);
    }
  }
  for (const [addr, h] of Object.entries(prevHosts)) {
    if (!own(next.hosts, addr)) {
      goneHosts.push({
        address: addr,
        label: h.label,
        status: "gone",
        newPorts: [],
        closedPorts: h.ports,
        newServices: [],
        newFindings: [],
        newWeb: [],
      });
      counts.goneHosts += 1;
    }
  }
  return { hasPrev: Boolean(prev), newHosts, goneHosts, changedHosts, counts };
}

/** A short line summarizing a diff, or null when nothing changed. */
export function diffSummary(diff: SnapshotDiff): string | null {
  if (!diff.hasPrev) return null;
  const bits: string[] = [];
  const { highFindings, newFindings, newWeb } = diff.counts;
  const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;
  if (highFindings) bits.push(`+${plural(highFindings, "high finding")}`);
  if (newFindings > highFindings)
    bits.push(`+${plural(newFindings - highFindings, highFindings ? "other finding" : "finding")}`);
  if (diff.counts.newHosts)
    bits.push(`+${diff.counts.newHosts} host${diff.counts.newHosts > 1 ? "s" : ""}`);
  if (diff.counts.goneHosts)
    bits.push(`−${diff.counts.goneHosts} host${diff.counts.goneHosts > 1 ? "s" : ""}`);
  if (diff.counts.newPorts)
    bits.push(`+${diff.counts.newPorts} port${diff.counts.newPorts > 1 ? "s" : ""}`);
  if (diff.counts.closedPorts)
    bits.push(`−${diff.counts.closedPorts} port${diff.counts.closedPorts > 1 ? "s" : ""}`);
  if (newWeb) bits.push(`+${plural(newWeb, "web origin")}`);
  return bits.length ? bits.join(" · ") : null;
}

/**
 * How much a host's change matters, for ordering the Changes panel: a new high finding,
 * then any new finding, then a new host you have in scope, then a risky new port, then a new
 * web origin, then the rest. Out-of-scope hosts sink below everything but what is gone.
 */
export function changeWeight(h: HostChange, scope?: "in" | "out"): number {
  if (h.status === "gone") return 0;
  let w = 10;
  if (h.newFindings.some((f) => isHigh(f.severity))) w = 100;
  else if (h.newFindings.length) w = 90;
  else if (h.status === "new" && scope === "in") w = 80;
  else if (h.newPorts.some((p) => riskyPort(p))) w = 70;
  else if (h.status === "new") w = 60;
  else if (h.newWeb.length) w = 50;
  else if (h.newPorts.length) w = 40;
  return scope === "out" ? Math.min(w, 5) : w;
}

/** Host changes in the order the panel lists them: most important first, then by address. */
export function rankChanges(
  list: HostChange[],
  scopeOf: (address: string) => "in" | "out" | undefined = () => undefined,
): HostChange[] {
  return [...list].sort(
    (a, b) =>
      changeWeight(b, scopeOf(b.address)) - changeWeight(a, scopeOf(a.address)) ||
      a.address.localeCompare(b.address),
  );
}

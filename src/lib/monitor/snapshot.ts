/**
 * Point-in-time snapshots of a scan, and the diff between two of them — the heart of
 * monitoring. A snapshot is just hosts → ports → services, derived from a drawn graph,
 * small enough to keep a history of in the browser. Nothing leaves the machine.
 */
import { addressFromId } from "@/lib/graph/labels";
import type { GraphData } from "@/lib/graph/types";

export type HostState = {
  label: string;
  ports: number[];
  /** Best-effort service/tech seen on a port, e.g. 22 → "OpenSSH". */
  services: Record<number, string>;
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

function portOf(label: string): number | null {
  const m = label.match(/^(\d{1,5})\//);
  const p = m ? Number(m[1]) : 0;
  return p > 0 && p < 65536 ? p : null;
}

/** Hosts → ports → services, walked out from each host node in a scan's graph. */
export function snapshotFromGraph(graph: GraphData, target: string, kicker?: string): Snapshot {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  const link = (a: string, b: string) => (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
  for (const l of graph.links) {
    link(l.source, l.target);
    link(l.target, l.source);
  }

  const hosts: Record<string, HostState> = {};
  for (const n of graph.nodes) {
    if (n.kind !== "host") continue;
    const addr = addressFromId(n.id);
    if (!addr) continue;
    // Ports a big scan lists on the host itself instead of drawing as nodes.
    const ports = new Set<number>(n.ports ?? []);
    const services: Record<number, string> = { ...n.services };
    const seen = new Set([n.id]);
    const queue = [n.id];
    while (queue.length) {
      const id = queue.shift()!;
      for (const next of adj.get(id) ?? []) {
        if (seen.has(next)) continue;
        const node = byId.get(next);
        if (!node) continue;
        // Stay in this host's territory — don't cross into another host.
        if (node.kind === "host" && next !== n.id) continue;
        // Software is shared: one node for every port running it, on any host. Walking
        // through it would hand this host the ports of others.
        if (node.kind === "tech") continue;
        // A web page can be shared too (two addresses, one name): a port reached through
        // one belongs to this host only if its id says so.
        if (node.kind === "port" && id !== n.id && !next.startsWith(`port:${addr}:`)) continue;
        seen.add(next);
        if (node.kind === "port") {
          const p = portOf(node.label);
          if (p) {
            ports.add(p);
            if (node.services?.[p]) services[p] = node.services[p];
            for (const t of adj.get(next) ?? []) {
              const tech = byId.get(t);
              if (tech?.kind === "tech") services[p] = tech.label;
            }
          }
        }
        queue.push(next);
      }
    }
    hosts[addr] = { label: n.label, ports: [...ports].sort((a, b) => a - b), services };
  }
  return { target, at: Date.now(), kicker, hosts };
}

export type HostChange = {
  address: string;
  label: string;
  status: "new" | "gone" | "changed";
  newPorts: number[];
  closedPorts: number[];
  newServices: Array<{ port: number; service: string }>;
};

export type SnapshotDiff = {
  hasPrev: boolean;
  newHosts: HostChange[];
  goneHosts: HostChange[];
  changedHosts: HostChange[];
  counts: { newHosts: number; goneHosts: number; newPorts: number; closedPorts: number };
};

/** What changed from `prev` to `next`. With no `prev`, everything is reported as the baseline. */
export function diffSnapshots(prev: Snapshot | null, next: Snapshot): SnapshotDiff {
  const newHosts: HostChange[] = [];
  const goneHosts: HostChange[] = [];
  const changedHosts: HostChange[] = [];
  const counts = { newHosts: 0, goneHosts: 0, newPorts: 0, closedPorts: 0 };

  const prevHosts = prev?.hosts ?? {};
  for (const [addr, h] of Object.entries(next.hosts)) {
    const before = prevHosts[addr];
    if (!before) {
      newHosts.push({
        address: addr,
        label: h.label,
        status: "new",
        newPorts: h.ports,
        closedPorts: [],
        newServices: h.ports
          .filter((p) => h.services[p])
          .map((p) => ({ port: p, service: h.services[p] })),
      });
      counts.newHosts += 1;
      counts.newPorts += h.ports.length;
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
    if (newPorts.length || closedPorts.length || newServices.length) {
      changedHosts.push({
        address: addr,
        label: h.label,
        status: "changed",
        newPorts,
        closedPorts,
        newServices,
      });
      counts.newPorts += newPorts.length;
      counts.closedPorts += closedPorts.length;
    }
  }
  for (const [addr, h] of Object.entries(prevHosts)) {
    if (!next.hosts[addr]) {
      goneHosts.push({
        address: addr,
        label: h.label,
        status: "gone",
        newPorts: [],
        closedPorts: h.ports,
        newServices: [],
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
  if (diff.counts.newHosts)
    bits.push(`+${diff.counts.newHosts} host${diff.counts.newHosts > 1 ? "s" : ""}`);
  if (diff.counts.goneHosts)
    bits.push(`−${diff.counts.goneHosts} host${diff.counts.goneHosts > 1 ? "s" : ""}`);
  if (diff.counts.newPorts)
    bits.push(`+${diff.counts.newPorts} port${diff.counts.newPorts > 1 ? "s" : ""}`);
  if (diff.counts.closedPorts)
    bits.push(`−${diff.counts.closedPorts} port${diff.counts.closedPorts > 1 ? "s" : ""}`);
  return bits.length ? bits.join(" · ") : null;
}

import { bySeverity, type HostChange, type SnapshotDiff } from "@/lib/monitor/snapshot";
import type { RunRecord } from "@/lib/monitor/watches.server";

/** The address in a host key (`dns:www.example.com` → `www.example.com`). */
const addressOf = (key: string) => key.replace(/^(dns|ip):/, "");

/** `port:www.example.com:443/tcp` → host and port number. */
function portOf(key: string): { host: string; port: number } | null {
  const m = key.match(/^port:(.+):(\d{1,5})\/(?:tcp|udp)$/);
  return m ? { host: m[1], port: Number(m[2]) } : null;
}

/** `finding:<type>:www.example.com/path|about` → `www.example.com`. */
function findingHost(key: string): string | null {
  const m = key.match(/^finding:[^:]*:([^/|]+)/);
  return m ? m[1].replace(/:\d+$/, "") : null;
}

/** `web:https://www.example.com:8443` → `www.example.com`. */
function webHost(key: string): string | null {
  try {
    return new URL(key.slice(4)).hostname.replace(/^\[|\]$/g, "") || null;
  } catch {
    return null;
  }
}

/**
 * A watch run's changes in the shape the Changes panel already draws. Null for a run that
 * has nothing to compare (the first run, or one that was already in the folder at the start).
 */
export function diffFromRun(run: RunRecord): SnapshotDiff | null {
  if (run.baseline || run.quiet) return null;
  const hosts = new Map<string, HostChange>();
  const entry = (address: string, label: string, status: HostChange["status"]) => {
    let h = hosts.get(address);
    if (!h) {
      h = {
        address,
        label,
        status,
        newPorts: [],
        closedPorts: [],
        newServices: [],
        newFindings: [],
        newWeb: [],
      };
      hosts.set(address, h);
    }
    return h;
  };
  for (const c of run.changes) {
    if (c.kind !== "host") continue;
    const address = addressOf(c.key);
    if (c.type === "gone") entry(address, c.label, "gone");
    else entry(address, c.type === "back" ? `${c.label} (back)` : c.label, "new");
  }
  for (const c of run.changes) {
    if (c.kind !== "port") continue;
    const p = portOf(c.key);
    if (!p) continue;
    const h = entry(p.host, p.host, "changed");
    if (c.type === "gone") h.closedPorts.push(p.port);
    else h.newPorts.push(p.port);
  }
  for (const c of run.changes) {
    if (c.type === "gone" || (c.kind !== "finding" && c.kind !== "web")) continue;
    const host = c.kind === "finding" ? findingHost(c.key) : webHost(c.key);
    if (!host) continue;
    const h = entry(host, host, "changed");
    if (c.kind === "web") h.newWeb.push(c.label);
    else h.newFindings.push({ severity: c.severity ?? "MEDIUM", title: c.label });
  }
  for (const h of hosts.values()) h.newFindings.sort(bySeverity);
  const all = [...hosts.values()];
  const newHosts = all.filter((h) => h.status === "new");
  const goneHosts = all.filter((h) => h.status === "gone");
  const changedHosts = all.filter((h) => h.status === "changed");
  const sum = (list: HostChange[], f: (h: HostChange) => number) =>
    list.reduce((n, h) => n + f(h), 0);
  return {
    hasPrev: true,
    newHosts,
    goneHosts,
    changedHosts,
    counts: {
      newHosts: newHosts.length,
      goneHosts: goneHosts.length,
      newPorts: sum(all, (h) => h.newPorts.length),
      closedPorts: sum(all, (h) => h.closedPorts.length),
      newFindings: sum(all, (h) => h.newFindings.length),
      highFindings: sum(
        all,
        (h) =>
          h.newFindings.filter((f) => f.severity === "HIGH" || f.severity === "CRITICAL").length,
      ),
      newWeb: sum(all, (h) => h.newWeb.length),
    },
  };
}

/**
 * What a watch knows about its target: one record per host and per open port, built
 * straight from BBOT's events (not from the drawn graph, which stops at 6,000 nodes), and
 * the rules that turn a finished run into alerts.
 *
 *   new   a key never seen in scope before
 *   back  a key that was declared gone and has returned
 *   gone  a key missing from two complete runs in a row
 *
 * A key missing from one run that returns in the next raises nothing: BBOT's passive
 * sources vary from run to run, and re-alerting known names gets a monitor muted.
 */
import { isPortNumber } from "@/lib/graph/bbot";

export type RecordKind = "dns" | "ip" | "port";

export type InvRecord = {
  kind: RecordKind;
  label: string;
  /** When the record was made and when a run last had it (milliseconds). */
  first: number;
  last: number;
  /** Runs in a row that did not have it. */
  misses: number;
  gone: boolean;
  /** Whether the latest run that had it saw it in scope (scope_distance 0). */
  inScope: boolean;
  /** Whether it has ever been seen in scope. A neighbour that later joins the scope is new. */
  scoped: boolean;
  /** What a host name resolved to in the latest run that had it: a detail of the name. */
  ips?: string[];
  /**
   * Each time the record was declared gone: the run time it was declared at, and the run
   * time it came back at (missing while it is still gone). The time slider reads these to
   * ghost a record for exactly the runs it was gone, even after it has returned. Absent on
   * records kept before the slider existed and on records that were never gone.
   */
  goneSpans?: GoneSpan[];
};

export type GoneSpan = { from: number; to?: number };

export type Inventory = {
  /** Complete runs counted so far. */
  seq: number;
  records: Record<string, InvRecord>;
};

export const emptyInventory = (): Inventory => ({ seq: 0, records: {} });

export type ScanFacts = {
  id?: string;
  name?: string;
  seeds: string[];
  /** The status of the scan's last SCAN event. Only FINISHED counts as a complete run. */
  status?: string;
  /** When that event was written (milliseconds), if it says. */
  at?: number;
};

type HostFact = { kind: "dns" | "ip"; label: string; distance: number; ips: string[] };
type PortFact = { label: string; distance: number };

export type RunFacts = {
  scan: ScanFacts;
  events: number;
  hosts: Map<string, HostFact>;
  ports: Map<string, PortFact>;
};

/** The type a BBOT JSON line starts with, read without parsing the line. */
const LEAD_TYPE = /^\{\s*"type"\s*:\s*"([A-Za-z_]+)"/;
const MAX_LINE = 8_000_000;

const hostKey = (name: string) =>
  /^[\d.]+$/.test(name) || name.includes(":") ? `ip:${name}` : `dns:${name}`;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * Reads a scan's events a piece at a time, so a very large output.json never has to fit in
 * memory. Only hosts, open ports and the scan's own status events are parsed; everything
 * else (HTTP responses, findings, URLs) is counted and skipped unread.
 */
export class RunReader {
  events = 0;
  private scan: ScanFacts = { seeds: [] };
  private hosts = new Map<string, HostFact>();
  private ports = new Map<string, PortFact>();
  private partial = "";

  push(chunk: string): void {
    const all = this.partial + chunk;
    const end = all.lastIndexOf("\n");
    this.partial = end === -1 ? all : all.slice(end + 1);
    if (this.partial.length > MAX_LINE) this.partial = "";
    if (end === -1) return;
    let from = 0;
    while (from <= end) {
      let to = all.indexOf("\n", from);
      if (to === -1 || to > end) to = end;
      this.line(all.slice(from, to));
      from = to + 1;
    }
  }

  /** The finished facts. A last line with no newline is read if it is whole JSON. */
  finish(): RunFacts {
    if (this.partial) this.line(this.partial);
    this.partial = "";
    // A port scan reports open ports on addresses it never reports by themselves.
    for (const [key, port] of [...this.ports]) {
      const host = key.slice(5, key.lastIndexOf(":"));
      const hk = hostKey(host);
      if (!this.hosts.has(hk)) {
        this.hosts.set(hk, {
          kind: hk.startsWith("ip:") ? "ip" : "dns",
          label: host,
          distance: port.distance,
          ips: [],
        });
      }
    }
    return { scan: this.scan, events: this.events, hosts: this.hosts, ports: this.ports };
  }

  private line(raw: string): void {
    const line = raw.trim();
    if (!line || line[0] !== "{") return;
    this.events += 1;
    const lead = line.match(LEAD_TYPE)?.[1]?.toUpperCase();
    if (
      lead !== "SCAN" &&
      lead !== "DNS_NAME" &&
      lead !== "IP_ADDRESS" &&
      lead !== "OPEN_TCP_PORT" &&
      lead !== "OPEN_UDP_PORT"
    ) {
      return;
    }
    let event: Record<string, unknown>;
    try {
      const value = JSON.parse(line) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      event = value as Record<string, unknown>;
    } catch {
      return;
    }
    if (lead === "SCAN") this.noteScan(event);
    else if (lead === "DNS_NAME" || lead === "IP_ADDRESS") this.noteHost(event, lead);
    else this.notePort(event, lead);
  }

  private noteScan(event: Record<string, unknown>): void {
    const data = event.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    const d = data as Record<string, unknown>;
    const target =
      d.target && typeof d.target === "object" && !Array.isArray(d.target)
        ? (d.target as Record<string, unknown>)
        : {};
    const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
    const seeds = list(target.seeds).length ? list(target.seeds) : list(target.target);
    const stamp = typeof event.timestamp === "number" ? event.timestamp : NaN;
    this.scan = {
      id: text(d.id) || text(event.id) || this.scan.id,
      name: text(d.name) || this.scan.name,
      seeds: seeds.length ? seeds : this.scan.seeds,
      // The last SCAN event is the closing one: its status is the run's outcome.
      status: text(d.status).toUpperCase() || undefined,
      at: Number.isFinite(stamp) ? Math.round(stamp * 1000) : this.scan.at,
    };
  }

  private noteHost(event: Record<string, unknown>, type: string): void {
    const name = text(event.data).toLowerCase();
    if (!name) return;
    const distance = scopeDistance(event);
    if (distance > 1) return;
    const key = type === "DNS_NAME" ? `dns:${name}` : `ip:${name}`;
    const ips = Array.isArray(event.resolved_hosts)
      ? event.resolved_hosts.filter((x): x is string => typeof x === "string").slice(0, 8)
      : [];
    const prev = this.hosts.get(key);
    if (prev) {
      prev.distance = Math.min(prev.distance, distance);
      for (const ip of ips) if (!prev.ips.includes(ip) && prev.ips.length < 8) prev.ips.push(ip);
      return;
    }
    this.hosts.set(key, { kind: type === "DNS_NAME" ? "dns" : "ip", label: name, distance, ips });
  }

  private notePort(event: Record<string, unknown>, type: string): void {
    const data = text(event.data);
    const host = (text(event.host) || data.split(":")[0] || "").toLowerCase();
    const raw =
      typeof event.port === "number" ? event.port : Number(data.match(/:(\d{1,5})$/)?.[1]);
    if (!host || !isPortNumber(raw)) return;
    const distance = scopeDistance(event);
    if (distance > 1) return;
    const proto = type === "OPEN_UDP_PORT" ? "udp" : "tcp";
    const key = `port:${host}:${raw}/${proto}`;
    const prev = this.ports.get(key);
    if (prev) prev.distance = Math.min(prev.distance, distance);
    else this.ports.set(key, { label: `${host}:${raw}/${proto}`, distance });
  }
}

function scopeDistance(event: Record<string, unknown>): number {
  const v = event.scope_distance;
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/** Read a whole scan from text already in memory (tests, a seed file small enough to hold). */
export function readRun(textOfRun: string): RunFacts {
  const reader = new RunReader();
  reader.push(textOfRun);
  return reader.finish();
}

/** True only when the scan's closing SCAN event says it ran to the end. */
export const isFinished = (scan: ScanFacts) => scan.status === "FINISHED";

// ---------------------------------------------------------------- comparing a run

/** A seed that names a domain, as opposed to an address, a range or an ASN. */
function isDomainSeed(seed: string): boolean {
  const host = seed
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d+$/, "");
  if (!host || host.includes(":") || /^[\d.]+$/.test(host) || /^as\d+$/.test(host)) return false;
  return /^[a-z0-9_*-]+(\.[a-z0-9_-]+)+$/.test(host);
}

/** A watch on domains alerts on names; the addresses they resolve to are a detail. */
export const isDomainWatch = (seeds: string[]) => seeds.length > 0 && seeds.every(isDomainSeed);

export type Change = {
  type: "new" | "back" | "gone";
  kind: "host" | "port";
  key: string;
  label: string;
};

export type Tally = {
  newHosts: number;
  newPorts: number;
  backHosts: number;
  backPorts: number;
  goneHosts: number;
  gonePorts: number;
};

export const emptyTally = (): Tally => ({
  newHosts: 0,
  newPorts: 0,
  backHosts: 0,
  backPorts: 0,
  goneHosts: 0,
  gonePorts: 0,
});

export function tally(changes: Change[]): Tally {
  const t = emptyTally();
  for (const c of changes) {
    const name = `${c.type}${c.kind === "host" ? "Hosts" : "Ports"}` as keyof Tally;
    t[name] += 1;
  }
  return t;
}

export type Applied = {
  changes: Change[];
  /** In-scope hosts and open ports in this run. */
  hosts: number;
  ports: number;
};

/**
 * Fold one complete run into the inventory and say what changed.
 * `quiet` records the run without alerting (a baseline, or history read from old runs).
 * Call it once per run, oldest first.
 */
export function applyRun(
  inv: Inventory,
  facts: RunFacts,
  opts: { at: number; quiet?: boolean },
): Applied {
  const { at, quiet = false } = opts;
  const domain = isDomainWatch(facts.scan.seeds);
  const changes: Change[] = [];
  inv.seq += 1;

  const alerting = (kind: RecordKind) => !quiet && (kind === "port" || !domain || kind === "dns");
  const present = new Set<string>();
  let hosts = 0;
  let ports = 0;

  const see = (key: string, kind: RecordKind, label: string, distance: number, ips?: string[]) => {
    present.add(key);
    const inScope = distance === 0;
    if (inScope && kind === "port") ports++;
    else if (inScope) hosts++;
    const rec = inv.records[key];
    const what = kind === "port" ? "port" : "host";
    if (!rec) {
      inv.records[key] = {
        kind,
        label,
        first: at,
        last: at,
        misses: 0,
        gone: false,
        inScope,
        scoped: inScope,
        ...(ips?.length ? { ips } : {}),
      };
      if (inScope && alerting(kind)) changes.push({ type: "new", kind: what, key, label });
      return;
    }
    const wasGone = rec.gone;
    if (wasGone) {
      const open = rec.goneSpans?.at(-1);
      if (open && open.to === undefined) open.to = at;
    }
    const joined = inScope && !rec.scoped;
    rec.last = at;
    rec.misses = 0;
    rec.gone = false;
    rec.label = label;
    rec.inScope = inScope;
    if (inScope) rec.scoped = true;
    if (ips?.length) rec.ips = ips;
    if (!alerting(kind)) return;
    if (joined) changes.push({ type: "new", kind: what, key, label });
    else if (wasGone && inScope) changes.push({ type: "back", kind: what, key, label });
  };

  for (const [key, h] of facts.hosts) see(key, h.kind, h.label, h.distance, h.ips);
  for (const [key, p] of facts.ports) see(key, "port", p.label, p.distance);

  for (const [key, rec] of Object.entries(inv.records)) {
    if (present.has(key)) continue;
    rec.misses += 1;
    if (rec.misses >= 2 && !rec.gone) {
      rec.gone = true;
      (rec.goneSpans ??= []).push({ from: at });
      if (rec.inScope && alerting(rec.kind)) {
        changes.push({
          type: "gone",
          kind: rec.kind === "port" ? "port" : "host",
          key,
          label: rec.label,
        });
      }
    }
  }
  return { changes, hosts, ports };
}

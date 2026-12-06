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
 *
 * Besides hosts and ports the inventory keeps findings (BBOT FINDING and VULNERABILITY events,
 * nmap script results), web origins (URL events, and an open port 80 or 443) and technology
 * (TECHNOLOGY events), under exactly the same rules.
 */
import { isPortNumber } from "@/lib/graph/bbot";
import { takeoverEvents } from "@/lib/graph/takeover";
import { cleanScanText } from "@/lib/text";

export type RecordKind = "dns" | "ip" | "port" | "finding" | "web" | "tech";

/** The kinds that are not hosts or ports. The time slider leaves them out. */
export type ExtraKind = "finding" | "web" | "tech";
export const isExtraKind = (kind: RecordKind): kind is ExtraKind =>
  kind === "finding" || kind === "web" || kind === "tech";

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
  /** A finding's severity (INFO, LOW, MEDIUM, HIGH, CRITICAL) as the latest run that had it said. */
  severity?: string;
  /** A finding's description, cut short. */
  detail?: string;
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
  /**
   * Set once a run has been folded in by a version that keeps findings, web origins and
   * technology. An older inventory has history without them, so the first run after the
   * upgrade records them quietly instead of announcing everything as new.
   */
  rich?: boolean;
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
export type ExtraFact = {
  kind: ExtraKind;
  label: string;
  distance: number;
  severity?: string;
  detail?: string;
};

export type RunFacts = {
  scan: ScanFacts;
  events: number;
  hosts: Map<string, HostFact>;
  ports: Map<string, PortFact>;
  /** Findings, web origins and technology, by key. */
  extras: Map<string, ExtraFact>;
};

/** The type a BBOT JSON line starts with, read without parsing the line. */
const LEAD_TYPE = /^\{\s*"type"\s*:\s*"([A-Za-z_]+)"/;
const MAX_LINE = 8_000_000;

const hostKey = (name: string) =>
  /^[\d.]+$/.test(name) || name.includes(":") ? `ip:${name}` : `dns:${name}`;

/** A string out of a scan event: one clean line (see src/lib/text.ts), or "". */
const text = (v: unknown): string => (typeof v === "string" ? cleanScanText(v).trim() : "");

const SEVERITIES = ["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"];

const clip = (value: string, max: number): string => {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** `https://WWW.Example.com:443/a?b` → `https://www.example.com`, or "" for anything else. */
export function originOf(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return "";
  }
}

/** The host part of an origin (`https://www.example.com:8443` → `www.example.com`). */
export const hostOfOrigin = (origin: string): string => {
  try {
    return new URL(origin).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "";
  }
};

const READ_TYPES = new Set([
  "SCAN",
  "DNS_NAME",
  "IP_ADDRESS",
  "OPEN_TCP_PORT",
  "OPEN_UDP_PORT",
  "FINDING",
  "VULNERABILITY",
  "URL",
  "TECHNOLOGY",
]);

/**
 * Reads a scan's events a piece at a time, so a very large output.json never has to fit in
 * memory. Only hosts, open ports, findings, web origins, technology and the scan's own
 * status events are parsed; everything else (HTTP responses and the like) is counted and
 * skipped unread.
 */
export class RunReader {
  events = 0;
  private scan: ScanFacts = { seeds: [] };
  private hosts = new Map<string, HostFact>();
  private ports = new Map<string, PortFact>();
  private extras = new Map<string, ExtraFact>();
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
    return {
      scan: this.scan,
      events: this.events,
      hosts: this.hosts,
      ports: this.ports,
      extras: this.extras,
    };
  }

  private line(raw: string): void {
    const line = raw.trim();
    if (!line || line[0] !== "{") return;
    this.events += 1;
    const lead = line.match(LEAD_TYPE)?.[1]?.toUpperCase();
    if (!lead || !READ_TYPES.has(lead)) return;
    let event: Record<string, unknown>;
    try {
      const value = JSON.parse(line) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      event = value as Record<string, unknown>;
    } catch {
      return;
    }
    if (lead === "SCAN") this.noteScan(event);
    else if (lead === "DNS_NAME" || lead === "IP_ADDRESS") {
      this.noteHost(event, lead);
      // A name left pointing at a service that gives missing names away (see takeover.ts).
      for (const finding of takeoverEvents(event)) this.noteFinding(finding, "VULNERABILITY");
    } else if (lead === "FINDING" || lead === "VULNERABILITY") this.noteFinding(event, lead);
    else if (lead === "URL") this.noteUrl(event);
    else if (lead === "TECHNOLOGY") this.noteTech(event);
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
      ? event.resolved_hosts
          .filter((x): x is string => typeof x === "string")
          .slice(0, 8)
          .map((x) => cleanScanText(x))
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
    // An open web port is a web origin even before a URL event says so.
    if (proto === "tcp" && (raw === 80 || raw === 443)) {
      const bare = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
      this.addExtra(`web:${raw === 443 ? "https" : "http"}://${bare}`, {
        kind: "web",
        label: `${raw === 443 ? "https" : "http"}://${bare}`,
        distance,
      });
    }
  }

  private addExtra(key: string, fact: ExtraFact): void {
    const prev = this.extras.get(key);
    if (!prev) {
      this.extras.set(key, fact);
      return;
    }
    prev.distance = Math.min(prev.distance, fact.distance);
    if (fact.severity && !prev.severity) prev.severity = fact.severity;
    if (fact.detail && !prev.detail) prev.detail = fact.detail;
  }

  private noteUrl(event: Record<string, unknown>): void {
    const distance = scopeDistance(event);
    if (distance > 1) return;
    const data = event.data_json ?? event.data;
    const url =
      typeof data === "string"
        ? text(data)
        : data && typeof data === "object" && !Array.isArray(data)
          ? text((data as Record<string, unknown>).url)
          : "";
    const origin = originOf(url);
    if (origin) this.addExtra(`web:${origin}`, { kind: "web", label: origin, distance });
  }

  private noteTech(event: Record<string, unknown>): void {
    const distance = scopeDistance(event);
    if (distance > 1) return;
    const data = event.data_json ?? event.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    const d = data as Record<string, unknown>;
    const tech = text(d.technology).toLowerCase();
    const host = (text(d.host) || text(event.host)).toLowerCase();
    if (!tech || !host) return;
    const at = typeof event.port === "number" && isPortNumber(event.port) ? `:${event.port}` : "";
    this.addExtra(`tech:${host}${at}|${clip(tech, 80)}`, {
      kind: "tech",
      label: `${clip(tech, 80)} on ${host}${at}`,
      distance,
    });
  }

  private noteFinding(event: Record<string, unknown>, type: string): void {
    const distance = scopeDistance(event);
    if (distance > 1) return;
    const data = event.data_json ?? event.data;
    const d =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : { description: typeof data === "string" ? data : "" };
    const host = (text(d.host) || text(event.host)).toLowerCase();
    const description = text(d.description);
    const name = text(d.name);
    const about = name || description;
    if (!about) return;
    const sev = text(d.severity).toUpperCase();
    const severity = SEVERITIES.includes(sev) ? sev : undefined;
    let path = "";
    try {
      const u = new URL(text(d.url));
      path = u.pathname;
    } catch {
      /* no URL, or not one */
    }
    // The same finding is the same finding when its severity or wording is tweaked later.
    const key = `finding:${type.toLowerCase()}:${host}${path}|${clip(about.toLowerCase(), 160)}`;
    this.addExtra(key.slice(0, 400), {
      kind: "finding",
      label: clip(host ? `${about} on ${host}` : about, 140),
      distance,
      severity,
      detail: clip(description || about, 300),
    });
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

export type ChangeKind = "host" | "port" | "finding" | "web" | "tech";

export type Change = {
  type: "new" | "back" | "gone";
  kind: ChangeKind;
  key: string;
  label: string;
  /** A finding's severity, when it said one. */
  severity?: string;
};

const changeKind = (kind: RecordKind): ChangeKind =>
  kind === "port" || isExtraKind(kind) ? kind : "host";

export type Tally = {
  newHosts: number;
  newPorts: number;
  backHosts: number;
  backPorts: number;
  goneHosts: number;
  gonePorts: number;
  // Added with findings, web origins and technology. A tally kept before that has none of
  // these, so a reader treats a missing one as zero.
  newFindings?: number;
  newWeb?: number;
  newTech?: number;
  backFindings?: number;
  backWeb?: number;
  backTech?: number;
  goneFindings?: number;
  goneWeb?: number;
  goneTech?: number;
  /** New findings rated high or critical. */
  highFindings?: number;
};

export const emptyTally = (): Tally => ({
  newHosts: 0,
  newPorts: 0,
  backHosts: 0,
  backPorts: 0,
  goneHosts: 0,
  gonePorts: 0,
  newFindings: 0,
  newWeb: 0,
  newTech: 0,
  backFindings: 0,
  backWeb: 0,
  backTech: 0,
  goneFindings: 0,
  goneWeb: 0,
  goneTech: 0,
  highFindings: 0,
});

const TALLY_WORD: Record<ChangeKind, string> = {
  host: "Hosts",
  port: "Ports",
  finding: "Findings",
  web: "Web",
  tech: "Tech",
};

export const isHighSeverity = (severity?: string) => severity === "HIGH" || severity === "CRITICAL";

export function tally(changes: Change[]): Tally {
  const t = emptyTally();
  for (const c of changes) {
    const name = `${c.type}${TALLY_WORD[c.kind]}` as keyof Tally;
    t[name] = (t[name] ?? 0) + 1;
    if (c.type === "new" && c.kind === "finding" && isHighSeverity(c.severity)) {
      t.highFindings = (t.highFindings ?? 0) + 1;
    }
  }
  return t;
}

export type Applied = {
  changes: Change[];
  /** In-scope hosts and open ports in this run. */
  hosts: number;
  ports: number;
  /** In-scope findings, web origins and technology in this run. */
  findings: number;
  web: number;
  tech: number;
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
  // An inventory kept before findings, web origins and technology were recorded learns them
  // quietly on its first run after the upgrade, so nothing already there is announced as new.
  const learning = inv.seq > 0 && !inv.rich;
  inv.seq += 1;
  inv.rich = true;

  const alerting = (kind: RecordKind) =>
    !quiet && (isExtraKind(kind) ? !learning : kind === "port" || !domain || kind === "dns");
  const present = new Set<string>();
  const count = { hosts: 0, ports: 0, findings: 0, web: 0, tech: 0 };

  const see = (
    rawKey: string,
    kind: RecordKind,
    rawLabel: string,
    distance: number,
    more: { ips?: string[]; severity?: string; detail?: string } = {},
  ) => {
    // Whatever reader made the facts, what is kept is clean text (see src/lib/text.ts).
    const key = cleanScanText(rawKey);
    const label = cleanScanText(rawLabel);
    present.add(key);
    const inScope = distance === 0;
    if (inScope) {
      if (kind === "port") count.ports++;
      else if (kind === "finding") count.findings++;
      else if (kind === "web") count.web++;
      else if (kind === "tech") count.tech++;
      else count.hosts++;
    }
    const { severity } = more;
    const ips = more.ips?.map((ip) => cleanScanText(ip));
    const detail = more.detail === undefined ? undefined : cleanScanText(more.detail);
    const what = changeKind(kind);
    const change = (type: Change["type"]): Change => ({
      type,
      kind: what,
      key,
      label,
      ...(severity ? { severity } : {}),
    });
    const rec = inv.records[key];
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
        ...(severity ? { severity } : {}),
        ...(detail ? { detail } : {}),
      };
      if (inScope && alerting(kind)) changes.push(change("new"));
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
    if (severity) rec.severity = severity;
    if (detail) rec.detail = detail;
    if (!alerting(kind)) return;
    if (joined) changes.push(change("new"));
    else if (wasGone && inScope) changes.push(change("back"));
  };

  for (const [key, h] of facts.hosts) see(key, h.kind, h.label, h.distance, { ips: h.ips });
  for (const [key, p] of facts.ports) see(key, "port", p.label, p.distance);
  for (const [key, x] of facts.extras ?? []) {
    see(key, x.kind, x.label, x.distance, { severity: x.severity, detail: x.detail });
  }

  for (const [key, rec] of Object.entries(inv.records)) {
    if (present.has(key)) continue;
    rec.misses += 1;
    if (rec.misses >= 2 && !rec.gone) {
      rec.gone = true;
      (rec.goneSpans ??= []).push({ from: at });
      if (rec.inScope && alerting(rec.kind)) {
        changes.push({
          type: "gone",
          kind: changeKind(rec.kind),
          key,
          label: rec.label,
          ...(rec.severity ? { severity: rec.severity } : {}),
        });
      }
    }
  }
  return { changes, ...count };
}

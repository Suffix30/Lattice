/**
 * The time slider's model: for a watch and one of its run times, what had been seen by
 * then, what was new in that run, and what had been declared gone. Pure functions over the
 * inventory's records and the run log, so the same code answers for a real watch (on the
 * server) and for the sample history (in the browser).
 */
import { isExtraKind } from "@/lib/monitor/inventory";
import type { GoneSpan, Inventory, InvRecord, RecordKind } from "@/lib/monitor/inventory";

/** What the slider needs from an inventory record. */
export type TimeRecord = {
  kind: RecordKind;
  /** The run time the record was first seen at. */
  first: number;
  /** Whether it has ever been seen in scope. */
  scoped: boolean;
  goneSpans?: GoneSpan[];
  /** Only for a record that was already gone before goneSpans were kept. */
  gone?: boolean;
  last?: number;
};

/** What a record looks like at one run. A record not in the map has not been seen yet. */
export type NodeState =
  /** Seen by this run and not gone. */
  | "seen"
  /** First seen in this run. */
  | "new"
  /** Declared gone earlier and back in this run. */
  | "back"
  /** Declared gone by this run (missing from two complete runs in a row). */
  | "ghost";

export type Counts = {
  /** Hosts present (seen and not gone). */
  hosts: number;
  /** Open ports present. */
  ports: number;
  /** Hosts and ports first seen in this run, plus those that came back. */
  fresh: number;
  /** Hosts and ports declared gone by this run (a port of a gone host is not counted twice). */
  gone: number;
};

export type Moment = {
  index: number;
  at: number;
  states: Map<string, NodeState>;
  counts: Counts;
};

export type MomentOptions = {
  /**
   * A watch on domains is about names: the addresses they resolve to are drawn but are not
   * counted or ringed as new or gone, the same as in the alerts.
   */
  namesOnly?: boolean;
};

/**
 * The spans a record was gone for. Records written since the slider existed carry them. A
 * record that was already gone before then has none: the run it was declared at is the
 * second run after the last one that had it. One that went and came back before then is
 * not known to have been gone, so it is never ghosted.
 */
export function goneSpansOf(rec: TimeRecord, runs: number[]): GoneSpan[] {
  if (rec.goneSpans) return rec.goneSpans;
  if (!rec.gone || rec.last === undefined) return [];
  const after = runs.filter((t) => t > rec.last!);
  return after.length >= 2 ? [{ from: after[1] }] : [];
}

const hostOfPort = (key: string): string[] => {
  const m = key.match(/^port:(.+):\d{1,5}\/(?:tcp|udp)$/);
  return m ? [`dns:${m[1]}`, `ip:${m[1]}`] : [];
};

/**
 * What the watch looked like at run `index` of `runs` (the times of its complete runs,
 * oldest first). A record missing from one run and back in the next is never ghosted: only
 * a record declared gone is, from the run it was declared at until the run it came back.
 */
export function stateAt(
  records: Record<string, TimeRecord>,
  runs: number[],
  index: number,
  opts: MomentOptions = {},
): Moment {
  const at = runs[index];
  const states = new Map<string, NodeState>();
  for (const [key, rec] of Object.entries(records)) {
    if (rec.first > at) continue;
    const spans = goneSpansOf(rec, runs);
    let state: NodeState = "seen";
    if (spans.some((s) => s.from <= at && (s.to === undefined || at < s.to))) state = "ghost";
    else if (spans.some((s) => s.to === at)) state = "back";
    // The first run of a history is a baseline: everything in it was there already.
    else if (rec.first === at && index > 0) state = "new";
    states.set(key, state);
  }

  const counts: Counts = { hosts: 0, ports: 0, fresh: 0, gone: 0 };
  for (const [key, state] of states) {
    const rec = records[key];
    if (opts.namesOnly && rec.kind === "ip") continue;
    // Only what is in scope (or has been) is counted, as in the runs' own totals.
    if (!rec.scoped) continue;
    const ownerHost = rec.kind === "port" ? hostOfPort(key).map((h) => states.get(h)) : [];
    const ownerSame = ownerHost.some((h) => h === state);
    if (state !== "ghost") {
      if (rec.kind === "port") counts.ports += 1;
      else counts.hosts += 1;
    }
    if (state === "ghost" || state === "new" || state === "back") {
      // A port that appeared or went with its host is part of that host's change.
      if (rec.kind === "port" && ownerSame) continue;
      if (state === "ghost") counts.gone += 1;
      else counts.fresh += 1;
    }
  }
  return { index, at, states, counts };
}

/** The compact form of the inventory the slider needs, for sending to the page. */
export function modelFrom(inv: Inventory, runs: number[]): Record<string, TimeRecord> {
  const out: Record<string, TimeRecord> = {};
  for (const [key, r] of Object.entries(inv.records) as Array<[string, InvRecord]>) {
    // The slider shows hosts and ports; findings, web origins and technology are not on it.
    if (isExtraKind(r.kind)) continue;
    const rec: TimeRecord = { kind: r.kind, first: r.first, scoped: r.scoped };
    if (r.goneSpans?.length) rec.goneSpans = r.goneSpans;
    else if (r.gone) {
      // Resolve the legacy case here, so the page needs neither `gone` nor `last`.
      const spans = goneSpansOf({ ...rec, gone: true, last: r.last }, runs);
      if (spans.length) rec.goneSpans = spans;
    }
    out[key] = rec;
  }
  return out;
}

/** The one-line summary of a run: what was there, what was new, what had gone. */
export function countLine(c: Counts): string {
  return `${c.hosts} ${c.hosts === 1 ? "host" : "hosts"} · ${c.ports} ${
    c.ports === 1 ? "port" : "ports"
  } · ${c.fresh} new · ${c.gone} gone`;
}

// ---------------------------------------------------------------- playing it

/** A month of history plays in about this long, whatever the number of runs. */
export const PLAY_MS = 10_000;
/** Few runs play slower per step than many, but no step takes longer than this. */
export const STEP_MS_MAX = 1500;

/** How long it takes to play from the first run to the last. */
export function playDuration(runCount: number): number {
  return runCount < 2 ? 0 : Math.min(PLAY_MS, (runCount - 1) * STEP_MS_MAX);
}

/** The run to show `elapsed` ms after starting to play at run `from`. */
export function playIndex(elapsed: number, from: number, runCount: number): number {
  if (runCount < 2) return 0;
  const perMs = (runCount - 1) / playDuration(runCount);
  return Math.max(0, Math.min(runCount - 1, from + Math.floor(elapsed * perMs + 1e-9)));
}

// ---------------------------------------------------------------- what is drawn

type GraphLike = {
  nodes: Array<{ id: string }>;
  links: Array<{ source: string; target: string; label?: string }>;
};

export type Visibility = {
  /** Not seen yet: not drawn, not clickable, not searched. */
  hidden: Set<string>;
  /** Declared gone: drawn faded. */
  ghost: Set<string>;
  /** New in this run (or back): carries the "new" ring. */
  fresh: Set<string>;
};

/** What one graph's nodes are joined to, worked out once and used for every step. */
export type GraphIndex = {
  ids: string[];
  neighbours: Map<string, string[]>;
};

export function indexGraph(graph: GraphLike): GraphIndex {
  const neighbours = new Map<string, string[]>();
  const add = (a: string, b: string) => {
    const list = neighbours.get(a);
    if (list) list.push(b);
    else neighbours.set(a, [b]);
  };
  for (const l of graph.links) {
    add(l.source, l.target);
    add(l.target, l.source);
  }
  return { ids: graph.nodes.map((n) => n.id), neighbours };
}

/**
 * Which drawn nodes are hidden, ghosted or ringed at one moment. A node the inventory knows
 * (a host or an open port) follows its record. Anything else (a web server, a technology, a
 * finding) follows the hosts it hangs off: shown while any of them is, ghosted when all the
 * shown ones are.
 */
export function visibilityAt(
  index: GraphIndex,
  records: Record<string, TimeRecord>,
  moment: Moment,
  opts: MomentOptions = {},
): Visibility {
  const hidden = new Set<string>();
  const ghost = new Set<string>();
  const fresh = new Set<string>();
  const mode = new Map<string, "hidden" | "ghost" | "on">();

  for (const id of index.ids) {
    const rec = records[id];
    if (!rec) continue;
    const state = moment.states.get(id);
    if (!state) mode.set(id, "hidden");
    else if (state === "ghost") mode.set(id, "ghost");
    else {
      mode.set(id, "on");
      if ((state === "new" || state === "back") && !(opts.namesOnly && rec.kind === "ip")) {
        fresh.add(id);
      }
    }
  }

  const decide = (id: string): "hidden" | "ghost" | "on" | undefined => {
    const seen = (index.neighbours.get(id) ?? [])
      .map((n) => mode.get(n))
      .filter((m): m is "hidden" | "ghost" | "on" => m !== undefined);
    if (!seen.length) return undefined;
    if (seen.every((m) => m === "hidden")) return "hidden";
    if (seen.every((m) => m !== "on")) return "ghost";
    return "on";
  };
  // A few passes reach a technology on a web server on a host.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const id of index.ids) {
      if (mode.has(id)) continue;
      const m = decide(id);
      if (m) {
        mode.set(id, m);
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const [id, m] of mode) {
    if (m === "hidden") hidden.add(id);
    else if (m === "ghost") ghost.add(id);
  }
  return { hidden, ghost, fresh };
}

/** The sample's and the watch's made-up or real hosts on the globe, as the slider sees them. */
type GeoLike = { ip: string; ports: number[]; flag?: string; dim?: boolean };

/**
 * Hosts on the globe and map at one moment: one not seen yet is left out, one declared
 * gone is greyed, one new is flagged, and the ports listed are the ones seen by then.
 * `namesOf` says which host names resolve to an address (from the graph's "resolves" links).
 */
export function timeGeo<T extends GeoLike>(
  hosts: T[],
  records: Record<string, TimeRecord>,
  moment: Moment,
  namesOf: Map<string, string[]>,
): T[] {
  const out: T[] = [];
  for (const h of hosts) {
    const key = `ip:${h.ip.toLowerCase()}`;
    const known = Boolean(records[key]);
    const state = moment.states.get(key);
    if (known && !state) continue;
    const labels = [h.ip.toLowerCase(), ...(namesOf.get(h.ip.toLowerCase()) ?? [])];
    const ports = h.ports.filter((p) => {
      const keys = labels.flatMap((l) => [`port:${l}:${p}/tcp`, `port:${l}:${p}/udp`]);
      const have = keys.filter((k) => records[k]);
      return have.length === 0 || have.some((k) => moment.states.has(k));
    });
    out.push({
      ...h,
      ports,
      flag: state === "new" || state === "back" ? "new" : undefined,
      dim: state === "ghost" ? true : undefined,
    });
  }
  return out;
}

/** Address → the host names that resolve to it, from a graph's "resolves" links. */
export function namesByAddress(graph: GraphLike): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of graph.links) {
    if (l.label !== "resolves") continue;
    if (!l.source.startsWith("dns:") || !l.target.startsWith("ip:")) continue;
    const ip = l.target.slice(3);
    const list = out.get(ip) ?? [];
    list.push(l.source.slice(4));
    out.set(ip, list);
  }
  return out;
}

// ---------------------------------------------------------------- the full set, once

/**
 * BBOT events for records the latest run no longer has, so the whole history can be laid out
 * once and a host that went is still on the map to be ghosted. Hosts and open ports only.
 */
export function eventsForRecords(inv: Inventory, only?: (rec: InvRecord) => boolean): string {
  const lines: string[] = [];
  for (const [key, r] of Object.entries(inv.records)) {
    if (only && !only(r)) continue;
    if (isExtraKind(r.kind)) continue;
    const distance = r.inScope ? 0 : 1;
    if (r.kind === "port") {
      const m = key.match(/^port:(.+):(\d{1,5})\/(tcp|udp)$/);
      if (!m) continue;
      const type = m[3] === "udp" ? "OPEN_UDP_PORT" : "OPEN_TCP_PORT";
      lines.push(
        JSON.stringify({
          type,
          data: `${m[1]}:${m[2]}`,
          host: m[1],
          port: Number(m[2]),
          scope_distance: distance,
          module: "inventory",
        }),
      );
    } else {
      lines.push(
        JSON.stringify({
          type: r.kind === "ip" ? "IP_ADDRESS" : "DNS_NAME",
          data: r.label,
          host: r.label,
          ...(r.ips?.length ? { resolved_hosts: r.ips } : {}),
          scope_distance: distance,
          module: "inventory",
        }),
      );
    }
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}

import type { Fact, GraphData, GraphLink, GraphNode, Kind } from "@/lib/graph/types";
import { cleanParse } from "@/lib/graph/clean";
import { hostRows, undrawnHosts } from "@/lib/graph/hosttable";
import { isList, listEvent, readList } from "@/lib/graph/plainlist";
import { marksOf, withLookAlikes } from "@/lib/graph/lookalike";
import { cnamesOf, takeoverEvents } from "@/lib/graph/takeover";
import { toolEvents } from "@/lib/graph/toolfeeds";
import { pageOfLine, slimResponse, WebEvidence } from "@/lib/graph/webevidence";

/** A BBOT output.json line. Only the fields Lattice draws are typed. */
type BbotEvent = {
  type?: string;
  id?: string;
  uuid?: string;
  data?: unknown;
  data_json?: unknown;
  host?: string;
  port?: number;
  resolved_hosts?: string[];
  /** Where the name points (from BBOT's `dns_children`), read by normalize. */
  cnames?: string[];
  parent?: string;
  tags?: string[];
  module?: string;
  scope_distance?: number;
  discovery_context?: string;
};

type Parsed = {
  event: BbotEvent;
  key: string;
  payload: Record<string, unknown> | null;
  text: string;
  /** Added by Lattice: an address that only appears as the host of open ports. */
  implied?: boolean;
};

/**
 * Most nodes drawn. Past this, open ports are shown on their hosts instead of as nodes,
 * and then the lowest-priority events are left out.
 */
const MAX_NODES = 6000;
const MAX_CHARS = 64_000_000;
/** Longest single event line a live feed waits for. */
const MAX_LINE = 8_000_000;

const SKIP = new Set([
  "SCAN",
  "FINISHED",
  "HTTP_RESPONSE",
  "WEB_PARAMETER",
  "WEBSCREENSHOT",
  "RAW_DNS_RECORD",
  "FILESYSTEM",
  "URL_UNVERIFIED",
  "URL_HINT",
  "GEOLOCATION",
]);

/**
 * The event types Lattice draws as what they are. Anything else BBOT sends (a new module's
 * own type, say) is still drawn, as a host-like node, and counted, so the import note and
 * the diagnostics block can say so.
 */
export const KNOWN_BBOT_TYPES = new Set([
  "DNS_NAME",
  "IP_ADDRESS",
  "VIRTUAL_HOST",
  "OPEN_TCP_PORT",
  "OPEN_UDP_PORT",
  "PROTOCOL",
  "URL",
  "WAF",
  "TECHNOLOGY",
  "FINDING",
  "VULNERABILITY",
  "EMAIL_ADDRESS",
  "IP_RANGE",
  "ASN",
  "STORAGE_BUCKET",
]);

/** What a scan file says about the run it came from, to tell targets and runs apart. */
export type ScanInfo = {
  /** What was scanned, short enough to show: BBOT's seeds, or nmap's command line. */
  subject: string;
  /** This run's own id, so the same run read twice counts once. */
  run?: string;
  /** True only when the file says the scan ran to the end. */
  finished?: boolean;
  /** How it was scanned (BBOT's preset, nmap's options), to keep different kinds of run apart. */
  profile?: string;
};

export type ParseOk = {
  ok: true;
  graph: GraphData;
  note: string;
  scan?: ScanInfo;
  /** Some hosts did not fit on the map, so this is not the whole picture of the run. */
  cut?: boolean;
};
export type ParseResult = ParseOk | { ok: false; error: string };

export function parseBbot(raw: string): ParseResult {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "Paste BBOT output.json, or one JSON event per line." };
  if (text.length > MAX_CHARS) {
    return { ok: false, error: "That file is too large to draw. Export a smaller BBOT run first." };
  }
  const feed = new BbotFeed();
  // A plain list (one name, address, host:port or URL per line) is read as events too.
  if (text[0] !== "{" && text[0] !== "[") {
    const read = readList(text);
    if (isList(read)) {
      for (const event of read.events) feed.add(event);
      return feed.build();
    }
  }
  // One event per line (output.json) goes through the feed, which skips the bulky event
  // types without parsing them; a JSON array or object is read whole.
  // (Pretty-printed JSON puts a comma between objects, so it never matches "}", newline, "{".)
  const lines = text.startsWith("{") && /\}[ \t]*\r?\n\s*\{/.test(text.slice(0, 2_000_000));
  if (lines) feed.push(text + "\n");
  else for (const event of collect(text)) feed.add(event);
  return feed.build();
}

/** The type a BBOT JSON line starts with, read without parsing the line. */
const LEAD_TYPE = /^\{\s*"type"\s*:\s*"([A-Za-z_]+)"/;

/**
 * Whether a line of BBOT output can end up on the map. HTTP responses, screenshots and the
 * like never do, and they are most of a web scan's bytes, so a scan's output can drop them.
 */
export function bbotLineDrawn(line: string): boolean {
  const lead = line.match(LEAD_TYPE)?.[1]?.toUpperCase();
  return !lead || !SKIP.has(lead);
}

/**
 * What a scan's output file keeps of a BBOT line: the line itself when it is drawn, a small
 * one with the address, title and status code for an HTTP response (the rest of it is most of
 * a web scan's bytes), and null for everything else that is never drawn.
 */
export function bbotKeepLine(line: string): string | null {
  if (bbotLineDrawn(line)) return line;
  return /^\{\s*"type"\s*:\s*"HTTP_RESPONSE"/i.test(line) ? slimResponse(line) : null;
}

/**
 * BBOT events gathered a piece at a time, from a scan or a file that is still being written.
 * Only events Lattice draws are kept, so a long scan full of HTTP responses stays small.
 * `build()` draws everything gathered so far, the same way `parseBbot` draws a whole file.
 */
export class BbotFeed {
  /** Events read, drawable or not. */
  events = 0;
  private rows: Parsed[] = [];
  private distant = 0;
  /** A last line still being written: kept until its newline arrives. */
  private partial = "";
  /** Page titles, status codes and paths seen on each site, for its node. */
  private web = new WebEvidence();
  /** From the scan's own SCAN events: what it scanned and whether it has finished. */
  private scan: ScanInfo | undefined;

  /** Add newline-delimited JSON. Returns how many drawable events it held. */
  push(text: string): number {
    const all = this.partial + text;
    const end = all.lastIndexOf("\n");
    this.partial = end === -1 ? all : all.slice(end + 1);
    // A runaway line with no newline is not an event; drop it rather than hold it forever.
    if (this.partial.length > MAX_LINE) this.partial = "";
    if (end === -1) return 0;
    const before = this.rows.length;
    for (const row of all.slice(0, end).split("\n")) {
      const line = row.trim();
      if (!line) continue;
      if (line[0] !== "{") {
        // A name, address, host:port or URL on its own line (a list another tool wrote).
        const event = listEvent(line);
        if (event) this.add(event);
        continue;
      }
      // HTTP responses and the like are most of a web scan's bytes; skip them unparsed.
      const lead = line.match(LEAD_TYPE)?.[1]?.toUpperCase();
      if (lead && SKIP.has(lead)) {
        this.events += 1;
        if (lead === "HTTP_RESPONSE") {
          const page = pageOfLine(line);
          if (page) this.web.add(page);
        }
        if (lead === "SCAN") {
          try {
            const value = JSON.parse(line) as unknown;
            if (isEvent(value)) this.noteScan(normalize(value));
          } catch {
            /* not a readable SCAN event */
          }
        }
        continue;
      }
      try {
        const value = JSON.parse(line) as unknown;
        // httpx, nuclei and naabu lines stand for several BBOT events.
        const tool = toolEvents(value);
        if (tool) this.addAll(tool);
        else if (isEvent(value)) this.add(value);
      } catch {
        /* skip bad lines */
      }
    }
    return this.rows.length - before;
  }

  /** The events one httpx, nuclei or naabu record stands for; a record with none still counts. */
  private addAll(events: BbotEvent[]): void {
    if (!events.length) this.events += 1;
    for (const event of events) this.add(event);
  }

  add(raw: BbotEvent): void {
    this.events += 1;
    this.take(raw);
    // A name left pointing at a service that gives missing names away gets a finding of its own.
    for (const finding of takeoverEvents(raw as Record<string, unknown>)) this.take(finding);
  }

  private take(raw: BbotEvent): void {
    const event = normalize(raw);
    const type = String(event.type ?? "").toUpperCase();
    if (type === "SCAN") this.noteScan(event);
    if (type === "HTTP_RESPONSE" || type === "URL") this.noteWeb(event, type);
    if (!type || SKIP.has(type)) return;
    const distance = typeof event.scope_distance === "number" ? event.scope_distance : 0;
    if (!isFinding(type) && distance > 1) {
      this.distant += 1;
      return;
    }
    const payload = objectData(event);
    const body = payload ? "" : textData(event);
    if (!payload && !body) return;
    const key = eventKey(event, type, payload, body);
    this.rows.push({ event: { ...event, type }, key, payload, text: body });
  }

  build(): ParseResult {
    if (!this.events) {
      return {
        ok: false,
        error:
          "No BBOT events in that text. Use output.json from the json output module, httpx, nuclei or naabu JSON lines, or a list of names, host:port pairs or URLs, one per line.",
      };
    }
    if (!this.rows.length) {
      return {
        ok: false,
        error: "Those events have nothing to draw. Hosts, ports, and findings are kept.",
      };
    }
    const drawn = draw(this.rows, this.events, this.distant, this.web);
    return cleanParse(this.scan ? { ...drawn, scan: this.scan } : drawn);
  }

  /** What a page said about itself, kept for the site's node. */
  private noteWeb(event: BbotEvent, type: string): void {
    const data = objectData(event);
    const url = typeof data?.url === "string" ? data.url : textData(event);
    if (!url) return;
    const code = Number(
      data?.status_code ?? (event.tags ?? []).join(" ").match(/\bstatus-(\d{3})\b/)?.[1],
    );
    const title = typeof data?.title === "string" ? data.title : undefined;
    // A bare URL event says only where a page is; one with a status or title says more.
    if (type === "URL" || title || code) {
      this.web.add({
        url,
        title,
        status: Number.isFinite(code) ? code : undefined,
        marks: marksOf(data),
      });
    }
  }

  /** BBOT writes a SCAN event when a scan starts and another, with its status, at the end. */
  private noteScan(event: BbotEvent): void {
    const data = objectData(event);
    if (!data) return;
    const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
    const target =
      data.target && typeof data.target === "object" && !Array.isArray(data.target)
        ? (data.target as Record<string, unknown>)
        : {};
    const seeds = list(target.seeds).length ? list(target.seeds) : list(target.target);
    const subject = scanSubject(seeds) || text(data.name) || this.scan?.subject;
    if (!subject) return;
    // The first SCAN event says RUNNING (or nothing); only the closing one says FINISHED.
    const status = text(data.status).toUpperCase();
    const preset =
      data.preset && typeof data.preset === "object" && !Array.isArray(data.preset)
        ? (data.preset as Record<string, unknown>)
        : null;
    const profile = preset
      ? ["flags", "require_flags", "exclude_flags", "modules", "exclude_modules"]
          .map((k) => `${k}=${list(preset[k]).sort().join(",")}`)
          .join(";")
      : undefined;
    this.scan = {
      subject,
      run: text(data.id) || event.id || this.scan?.run,
      finished: status === "FINISHED" || (!status && this.scan?.finished === true),
      profile: profile ?? this.scan?.profile,
    };
  }
}

/** A scan's targets as one short line; a long list is cut and told apart by a short hash. */
function scanSubject(seeds: string[]): string {
  const all = [...new Set(seeds.map((s) => s.toLowerCase()))].sort();
  if (all.length <= 3) return all.join(", ");
  let hash = 2166136261;
  for (const ch of all.join(" ")) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619) >>> 0;
  const tag = hash.toString(16).padStart(8, "0").slice(0, 6);
  return `${all.slice(0, 2).join(", ")} +${all.length - 2} more (${tag})`;
}

/** A real port number: a whole number from 1 to 65535. */
export function isPortNumber(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value < 65536;
}

function isPortType(type: string | undefined): boolean {
  return type === "OPEN_TCP_PORT" || type === "OPEN_UDP_PORT";
}

/** The host node key a port event belongs to, as `dns:` or `ip:`. */
function hostKeyOf(host: string): string {
  return /^[\d.]+$/.test(host) || host.includes(":") ? `ip:${host}` : `dns:${host}`;
}

/**
 * A port scan over an address range reports open ports on addresses it never reports by
 * themselves. Add a host for each such address, just before its first port, so the ports
 * hang off their host instead of floating loose.
 */
function withImpliedHosts(parsed: Parsed[]): Parsed[] {
  const keys = new Set(parsed.map((row) => row.key));
  const out: Parsed[] = [];
  for (const row of parsed) {
    const host = (row.event.host || "").toLowerCase();
    if (isPortType(row.event.type) && host) {
      const key = hostKeyOf(host);
      if (!keys.has(`dns:${host}`) && !keys.has(`ip:${host}`)) {
        keys.add(key);
        out.push({
          event: {
            type: key.startsWith("ip:") ? "IP_ADDRESS" : "DNS_NAME",
            data: host,
            host,
            parent: row.event.parent,
            module: row.event.module,
            scope_distance: row.event.scope_distance,
            resolved_hosts: row.event.resolved_hosts,
            tags: [],
          },
          key,
          payload: null,
          text: host,
          implied: true,
        });
      }
    }
    out.push(row);
  }
  return out;
}

/**
 * Draw what was read. A run with more than MAX_NODES nodes is drawn from the most important
 * ones, and the table of every host it found (with ports, web origins and findings) is kept
 * beside the drawn graph, so what did not fit on the map is still saved, compared and reported.
 */
function draw(rows: Parsed[], events: number, distant: number, web: WebEvidence): ParseOk {
  const first = drawAt(rows, events, distant, web, MAX_NODES);
  if (!first.dropped) return first.result;
  const all = drawAt(rows, events, distant, web, Infinity).result.graph;
  const result = first.result;
  result.graph.hosts = hostRows(all);
  const undrawn = undrawnHosts(result.graph);
  if (result.cut && undrawn > 0) {
    result.note += ` � ${undrawn} ${undrawn === 1 ? "host" : "hosts"} did not fit on the map; all are in the table, the report and Changes`;
  }
  return result;
}

function drawAt(
  rows: Parsed[],
  events: number,
  distant: number,
  web: WebEvidence,
  limit: number,
): { result: ParseOk; dropped: boolean } {
  let parsed = withImpliedHosts(rows);

  // Too many to draw one by one (a port scan over whole address ranges): show each open
  // port on its host instead of as a node of its own.
  const portsByHost = new Map<string, Array<{ port: number; label: string }>>();
  const portAlias = new Map<string, string>();
  const keyCount = new Set(parsed.map((row) => row.key)).size;
  let folded = 0;
  if (keyCount > MAX_NODES) {
    const seenPorts = new Set<string>();
    parsed = parsed.filter((row) => {
      if (!isPortType(row.event.type)) return true;
      const host = (row.event.host || "").toLowerCase();
      if (!host) return true;
      const hostKey = hostKeyOf(host);
      for (const id of [row.event.id, row.event.uuid, row.key]) if (id) portAlias.set(id, hostKey);
      if (!seenPorts.has(row.key)) {
        seenPorts.add(row.key);
        folded += 1;
        const proto = row.event.type === "OPEN_UDP_PORT" ? "udp" : "tcp";
        const port = Number(row.event.port ?? portFrom(row.text));
        const list = portsByHost.get(hostKey) ?? [];
        list.push({ port, label: `${row.event.port ?? portFrom(row.text)}/${proto}` });
        portsByHost.set(hostKey, list);
      }
      return false;
    });
  }

  // Rank each key by its best event type, then by where it first appears in the file.
  const rank = new Map<string, { tier: number; first: number }>();
  parsed.forEach((row, i) => {
    const tier = priority(row.event.type ?? "");
    const prev = rank.get(row.key);
    if (!prev) rank.set(row.key, { tier, first: i });
    else if (tier > prev.tier) prev.tier = tier;
  });

  const unique = [...rank.entries()].sort(
    (a, b) => b[1].tier - a[1].tier || a[1].first - b[1].first,
  );
  const keptKeys = new Set(unique.slice(0, limit).map(([key]) => key));
  const truncated = unique.length - keptKeys.size;
  // A host left off the map takes its ports with it, so the run can't be compared whole.
  const hostTier = priority("IP_ADDRESS");
  const cut = unique.slice(limit).some(([, r]) => r.tier >= hostTier);

  const nodes = new Map<string, GraphNode>();
  const alias = new Map<string, string>();
  let collapsedUrls = 0;

  for (const row of parsed) {
    const nodeId = nodeIdFor(row);
    // A second URL on an origin that already has a drawn node folds into it.
    if (row.event.type === "URL" && nodes.has(nodeId)) collapsedUrls += 1;
    const ids = [row.event.id, row.event.uuid, row.key].filter((v): v is string => Boolean(v));
    for (const id of ids) alias.set(id, nodeId);
    if (!keptKeys.has(row.key) && !nodes.has(nodeId)) continue;
    const existing = nodes.get(nodeId);
    if (existing) {
      merge(existing, row);
      continue;
    }
    if (nodes.size >= limit && !keptKeys.has(row.key)) continue;
    nodes.set(nodeId, toNode(nodeId, row));
  }
  // What the pages of a site said about themselves goes on the site's node.
  for (const node of nodes.values()) {
    if (node.id.startsWith("web:")) node.facts.push(...web.facts(node.id.slice(4)));
  }
  // Whatever hung off a folded port (a web server on it, say) hangs off its host instead.
  for (const [id, hostKey] of portAlias) if (!alias.has(id)) alias.set(id, hostKey);

  for (const [hostKey, ports] of portsByHost) {
    const node = nodes.get(hostKey);
    if (!node) continue;
    const sorted = ports.map((p) => p.label).sort((a, b) => parseInt(a) - parseInt(b));
    const shown = sorted.length > 40 ? `${sorted.slice(0, 40).join(", ")} …` : sorted.join(", ");
    node.facts.push({ k: "Open ports", v: shown });
    // The full list, as numbers, for Changes, the report and the world map.
    node.ports = [...new Set(ports.map((p) => p.port).filter(isPortNumber))].sort((a, b) => a - b);
    node.role = `${node.role} · ${ports.length} open ${ports.length === 1 ? "port" : "ports"}`;
  }

  const links: GraphLink[] = [];
  const seen = new Set<string>();
  const addLink = (source: string, target: string, label: string) => {
    if (!source || !target || source === target) return;
    if (!nodes.has(source) || !nodes.has(target)) return;
    const key = `${source}|${target}|${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ source, target, label });
  };

  // IPv4 ranges on the map, to hang addresses on when BBOT names no parent for them.
  const ranges: Array<{ id: string; base: number; mask: number }> = [];
  for (const row of parsed) {
    if (row.event.type !== "IP_RANGE") continue;
    const m = row.text.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/);
    const base = m ? ipv4(m[1]) : null;
    const id = alias.get(row.key);
    if (base == null || !m || !id || !nodes.has(id)) continue;
    const bits = Number(m[2]);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    ranges.push({ id, base: (base & mask) >>> 0, mask });
  }
  const rangeOf = (ip: string): string | undefined => {
    const n = ipv4(ip);
    if (n == null) return undefined;
    let best: { id: string; mask: number } | undefined;
    for (const r of ranges) {
      if ((n & r.mask) >>> 0 === r.base && (!best || r.mask > best.mask)) best = r;
    }
    return best?.id;
  };

  for (const row of parsed) {
    const child = alias.get(row.event.id ?? "") ?? alias.get(row.key);
    if (!child || !nodes.has(child)) continue;
    const host = (row.event.host || "").toLowerCase();
    const hostId = host ? (alias.get(`dns:${host}`) ?? alias.get(`ip:${host}`)) : undefined;
    const parent = row.event.parent ? alias.get(row.event.parent) : undefined;
    // An open port belongs to its host, whichever event led BBOT to it.
    if (isPortType(row.event.type) && hostId && hostId !== child) addLink(hostId, child, "open");
    else if (parent && nodes.has(parent)) addLink(parent, child, row.event.module || "found");
    else if (hostId && hostId !== child) addLink(hostId, child, "on");
    else if (row.event.type === "IP_ADDRESS") {
      const range = rangeOf(row.text);
      if (range) addLink(range, child, "in range");
    }
    for (const ip of row.event.resolved_hosts ?? []) {
      const ipId = alias.get(`ip:${ip.toLowerCase()}`);
      const dnsId = alias.get(row.key);
      if (ipId && dnsId) addLink(dnsId, ipId, "resolves");
    }
  }

  const findings = [...nodes.values()].filter((n) => n.kind === "finding").length;
  const noteParts = [`${nodes.size} nodes from ${events} events`];
  if (findings) noteParts.push(`${findings} findings`);
  if (folded) noteParts.push(`${folded} open ports shown on their hosts`);
  if (collapsedUrls) {
    noteParts.push(
      collapsedUrls === 1
        ? "1 URL path folded into its origin"
        : `${collapsedUrls} URL paths folded into their origin`,
    );
  }
  if (distant) noteParts.push("hops beyond the target were left out");
  if (truncated > 0) noteParts.push(`${truncated} lower-priority events did not fit`);
  const unknown = [...nodes.values()].filter((n) => {
    const t = typeOf(n);
    return t && !KNOWN_BBOT_TYPES.has(t);
  }).length;
  if (unknown) {
    noteParts.push(
      `${unknown} ${unknown === 1 ? "event" : "events"} of a type Lattice doesn't know, drawn as hosts (see Layout, Diagnostics)`,
    );
  }

  return {
    dropped: truncated > 0,
    result: {
      ok: true,
      cut,
      note: noteParts.join(" · "),
      // Hosts that share a certificate, page, favicon or TLS setup get a dashed link.
      graph: withLookAlikes({
        title: "Scan map",
        kicker: "BBOT events · drawn in Lattice",
        nodes: [...nodes.values()],
        links,
      }),
    },
  };
}

function collect(text: string): BbotEvent[] {
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const value = JSON.parse(text) as unknown;
      if (Array.isArray(value)) return value.flatMap(eventsOf);
      if (!Array.isArray(value) && eventsOf(value).length) return eventsOf(value);
      if (
        value &&
        typeof value === "object" &&
        Array.isArray((value as { events?: unknown }).events)
      ) {
        return (value as { events: unknown[] }).events.filter(isEvent);
      }
    } catch {
      /* newline JSON */
    }
  }
  const out: BbotEvent[] = [];
  for (const row of text.split(/\r?\n/)) {
    const trimmed = row.trim();
    if (!trimmed || trimmed[0] !== "{") continue;
    try {
      out.push(...eventsOf(JSON.parse(trimmed) as unknown));
    } catch {
      /* skip bad lines */
    }
  }
  return out;
}

/** A parsed JSON value as BBOT events: itself, or what an httpx, nuclei or naabu record stands for. */
function eventsOf(value: unknown): BbotEvent[] {
  const tool = toolEvents(value);
  if (tool) return tool;
  return isEvent(value) ? [value] : [];
}

function isEvent(value: unknown): value is BbotEvent {
  return (
    Boolean(value) && typeof value === "object" && typeof (value as BbotEvent).type === "string"
  );
}

/** Coerce an untrusted JSON event into the field types the parser relies on. */
function normalize(value: BbotEvent): BbotEvent {
  const raw = value as Record<string, unknown>;
  const str = (v: unknown): string | undefined =>
    typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined;
  const strList = (v: unknown): string[] | undefined =>
    Array.isArray(v) ? v.map(str).filter((s): s is string => s != null) : undefined;
  const num = (v: unknown): number | undefined => {
    const n = typeof v === "string" && v.trim() ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? n : undefined;
  };
  return {
    type: String(raw.type),
    id: str(raw.id),
    uuid: str(raw.uuid),
    data: raw.data,
    data_json: raw.data_json,
    host: str(raw.host),
    port: num(raw.port),
    resolved_hosts: strList(raw.resolved_hosts),
    cnames: cnamesOf(raw),
    parent: str(raw.parent),
    tags: strList(raw.tags),
    module: str(raw.module),
    scope_distance: num(raw.scope_distance),
    discovery_context: str(raw.discovery_context),
  };
}

function objectData(event: BbotEvent): Record<string, unknown> | null {
  const raw = event.data_json ?? event.data;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return null;
}

function textData(event: BbotEvent): string {
  const raw = event.data;
  if (typeof raw === "string") return raw.trim();
  if (typeof raw === "number") return String(raw);
  return "";
}

function eventKey(
  event: BbotEvent,
  type: string,
  payload: Record<string, unknown> | null,
  text: string,
): string {
  if (type === "URL") {
    const url = typeof payload?.url === "string" ? payload.url : text;
    const origin = originOf(url);
    if (origin) return `web:${origin}`;
  }
  if (type === "DNS_NAME") return `dns:${text.toLowerCase()}`;
  if (type === "IP_ADDRESS") return `ip:${text.toLowerCase()}`;
  if (type === "OPEN_TCP_PORT" || type === "OPEN_UDP_PORT") {
    const proto = type === "OPEN_UDP_PORT" ? "udp" : "tcp";
    const host = (event.host || text.split(":")[0] || "host").toLowerCase();
    const port = event.port ?? portFrom(text);
    return `port:${host}:${port}/${proto}`;
  }
  if (type === "TECHNOLOGY" && payload) {
    const tech = String(payload.technology ?? "tech").toLowerCase();
    const host = String(payload.host ?? event.host ?? "").toLowerCase();
    return `tech:${host}:${event.port ?? ""}:${tech}`;
  }
  if (type === "EMAIL_ADDRESS") return `mail:${text.toLowerCase()}`;
  if (type === "ASN") return `asn:${text.toLowerCase() || event.id || "asn"}`;
  return event.id || `${type}:${text || JSON.stringify(payload)}`;
}

function nodeIdFor(row: Parsed): string {
  return row.key;
}

/** BBOT reports problems as FINDING, and the more serious ones (with a severity) as VULNERABILITY. */
function isFinding(type: string): boolean {
  return type === "FINDING" || type === "VULNERABILITY";
}

function priority(type: string): number {
  switch (type) {
    case "VULNERABILITY":
      return 9;
    case "FINDING":
      return 8;
    case "OPEN_TCP_PORT":
    case "OPEN_UDP_PORT":
      return 7;
    case "DNS_NAME":
    case "IP_ADDRESS":
      return 6;
    case "TECHNOLOGY":
    case "PROTOCOL":
    case "WAF":
      return 5;
    case "EMAIL_ADDRESS":
    case "STORAGE_BUCKET":
    case "ASN":
      return 4;
    case "URL":
      return 3;
    default:
      return 2;
  }
}

function toNode(id: string, row: Parsed): GraphNode {
  const type = row.event.type ?? "EVENT";
  const kind = kindFor(type);
  const label = labelFor(row);
  const distance = row.event.scope_distance ?? 0;
  const zone = distance === 0 ? "In scope" : `Distance ${distance}`;
  const facts: Fact[] = [];
  const push = (k: string, v: unknown) => {
    if (v == null || v === "") return;
    facts.push({ k, v: String(v) });
  };
  push("Type", type);
  push("Module", row.event.module);
  push("Host", row.event.host);
  push("Port", row.event.port);
  if (row.payload) {
    push("Severity", row.payload.severity);
    push("Confidence", row.payload.confidence);
    push("URL", row.payload.url);
    push("Template", row.payload.template);
    push("Matcher", row.payload.matcher);
    const cves = row.payload.cves;
    if (Array.isArray(cves) && cves.length) push("CVEs", cves.join(", "));
  }
  if (row.event.discovery_context) push("Context", clip(row.event.discovery_context, 180));
  if (type === "DNS_NAME") {
    push("Addresses", addressesOf(row.event.resolved_hosts).join(", "));
    push("CNAME", (row.event.cnames ?? []).join(", "));
  }
  const tags = keptTags([], row.event.tags);
  return {
    id,
    label: clip(label, 42),
    kind,
    zone,
    role: roleFor(type, row),
    summary: summaryFor(row),
    facts,
    tags,
  };
}

/** Most addresses kept for one name: a CDN name can resolve to dozens. */
const MAX_ADDRESSES = 16;

/**
 * The addresses a name resolved to, as BBOT lists them on the name's own event. BBOT often
 * sends no event for the addresses themselves, so this is the only place they are.
 */
function addressesOf(list: string[] | undefined, have: string[] = []): string[] {
  const out = [...have];
  for (const raw of list ?? []) {
    const ip = raw.trim().toLowerCase();
    const ok = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || /^[0-9a-f:]+:[0-9a-f:]*$/.test(ip);
    if (ok && !out.includes(ip) && out.length < MAX_ADDRESSES) out.push(ip);
  }
  return out;
}

function merge(node: GraphNode, row: Parsed): void {
  // The same name seen again may have resolved to more addresses.
  if (row.event.type === "DNS_NAME" && row.event.resolved_hosts?.length) {
    const at = node.facts.findIndex((f) => f.k === "Addresses");
    const have = at >= 0 ? node.facts[at].v.split(", ") : [];
    const next = addressesOf(row.event.resolved_hosts, have);
    if (next.length > have.length) {
      const fact = { k: "Addresses", v: next.join(", ") };
      if (at >= 0) node.facts[at] = fact;
      else node.facts.push(fact);
    }
  }
  if (row.event.type === "DNS_NAME" && row.event.cnames?.length) {
    const at = node.facts.findIndex((f) => f.k === "CNAME");
    const have = at >= 0 ? node.facts[at].v.split(", ") : [];
    const next = [...new Set([...have, ...row.event.cnames])].slice(0, 4);
    if (next.length > have.length) {
      const fact = { k: "CNAME", v: next.join(", ") };
      if (at >= 0) node.facts[at] = fact;
      else node.facts.push(fact);
    }
  }
  node.tags = keptTags(node.tags, row.event.tags);
}

/** Most tags kept on one node. */
const MAX_TAGS = 16;
/** Tags that decide what Lattice does with a host, kept before any other. */
const KEY_TAGS = new Set(["in-scope", "target", "affiliate"]);

/** A node's tags with an event's added: lower case, no repeats, the deciding ones first. */
function keptTags(have: string[], more: string[] | undefined): string[] {
  const all = [...new Set([...have, ...(more ?? []).map((tag) => tag.toLowerCase())])];
  const key = all.filter((tag) => KEY_TAGS.has(tag) || /^(cdn|waf)-/.test(tag));
  return [...new Set([...key, ...all])].slice(0, MAX_TAGS);
}

/** The BBOT event type a node was drawn from, from its Type fact. */
export function typeOf(node: { facts: { k: string; v: string }[] }): string {
  return node.facts.find((f) => f.k === "Type")?.v ?? "";
}

function kindFor(type: string): Kind {
  switch (type) {
    case "DNS_NAME":
    case "IP_ADDRESS":
    case "VIRTUAL_HOST":
      return "host";
    case "OPEN_TCP_PORT":
    case "OPEN_UDP_PORT":
    case "PROTOCOL":
      return "port";
    case "URL":
    case "WAF":
      return "web";
    case "TECHNOLOGY":
      return "tech";
    case "FINDING":
    case "VULNERABILITY":
      return "finding";
    case "EMAIL_ADDRESS":
      return "mail";
    case "IP_RANGE":
    case "ASN":
      return "net";
    default:
      return "host";
  }
}

function labelFor(row: Parsed): string {
  const type = row.event.type ?? "";
  if (isFinding(type) && row.payload)
    return String(row.payload.name || row.payload.description || "Finding");
  if (type === "TECHNOLOGY" && row.payload) return String(row.payload.technology || "tech");
  if (type === "PROTOCOL" && row.payload) return String(row.payload.protocol || "protocol");
  if (type === "URL") return originOf(urlText(row)) || urlText(row) || "URL";
  if (type === "OPEN_TCP_PORT" || type === "OPEN_UDP_PORT") {
    const proto = type === "OPEN_UDP_PORT" ? "udp" : "tcp";
    const port = row.event.port ?? portFrom(row.text);
    return `${port}/${proto}`;
  }
  if (row.payload) {
    const named = row.payload.name || row.payload.technology || row.payload.protocol;
    if (named) return String(named);
  }
  return row.text || type;
}

function roleFor(type: string, row: Parsed): string {
  if (isFinding(type)) return String(row.payload?.severity || "Finding");
  switch (type) {
    case "DNS_NAME":
      return "Hostname";
    case "IP_ADDRESS":
      if (row.implied) return "Address";
      return (row.event.tags ?? []).includes("self") ? "This machine · scan origin" : "Address";
    case "OPEN_TCP_PORT":
    case "OPEN_UDP_PORT":
      return "Open port";
    case "URL":
      return "Web origin";
    case "TECHNOLOGY":
      return "Technology";
    case "EMAIL_ADDRESS":
      return "Mailbox";
    case "ASN":
      return "Network";
    case "STORAGE_BUCKET":
      return "Bucket";
    default:
      return type.replaceAll("_", " ").toLowerCase();
  }
}

function summaryFor(row: Parsed): string {
  const type = row.event.type ?? "Event";
  if (isFinding(type) && row.payload) {
    return clip(
      String(row.payload.description || row.payload.name || "Finding from the scan."),
      280,
    );
  }
  if (type === "TECHNOLOGY" && row.payload) {
    const where = row.payload.url || row.event.host || "the host";
    return `${row.payload.technology} was reported on ${where}.`;
  }
  if (type === "URL")
    return `Pages on ${originOf(urlText(row)) || urlText(row) || "this site"} are folded into this one node.`;
  if (type === "OPEN_TCP_PORT" || type === "OPEN_UDP_PORT") {
    return `${row.text || "This port"} was open.`;
  }
  if (row.implied)
    return `BBOT found open ports on ${row.text} without reporting the address itself, so Lattice added it to hold them.`;
  const host = row.event.host ? ` on ${row.event.host}` : "";
  return `${labelFor(row)} came back as ${type.replaceAll("_", " ").toLowerCase()}${host}.`;
}

/** URL events carry the address as plain `data` or as `data_json.url`. */
function urlText(row: Parsed): string {
  const url = row.payload?.url;
  return typeof url === "string" ? url : row.text;
}

function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    if (!url.host) return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

function ipv4(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const v = Number(p);
    if (!/^\d{1,3}$/.test(p) || v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function portFrom(value: string): number {
  const match = value.match(/:(\d{1,5})$/);
  return match ? Number(match[1]) : 0;
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

import type { Fact, GraphData, GraphLink, GraphNode, Kind } from "@/lib/graph/types";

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
};

const MAX_NODES = 160;
const MAX_CHARS = 8_000_000;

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

export type ParseOk = { ok: true; graph: GraphData; note: string };
export type ParseResult = ParseOk | { ok: false; error: string };

export function parseBbot(raw: string): ParseResult {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "Paste BBOT output.json, or one JSON event per line." };
  if (text.length > MAX_CHARS) {
    return { ok: false, error: "That file is too large to draw. Export a smaller BBOT run first." };
  }

  const records = collect(text).map(normalize);
  if (!records.length) {
    return {
      ok: false,
      error: "No BBOT events in that text. Use output.json from the json output module.",
    };
  }

  const parsed: Parsed[] = [];
  let distant = 0;
  for (const event of records) {
    const type = String(event.type ?? "").toUpperCase();
    if (!type || SKIP.has(type)) {
      continue;
    }
    const distance = typeof event.scope_distance === "number" ? event.scope_distance : 0;
    if (type !== "FINDING" && distance > 1) {
      distant += 1;
      continue;
    }
    const payload = objectData(event);
    const body = payload ? "" : textData(event);
    if (!payload && !body) continue;
    const key = eventKey(event, type, payload, body);
    parsed.push({ event: { ...event, type }, key, payload, text: body });
  }

  if (!parsed.length) {
    return {
      ok: false,
      error: "Those events have nothing to draw. Hosts, ports, and findings are kept.",
    };
  }

  const rank = new Map<string, number>();
  parsed.forEach((row, i) => {
    const score = priority(row.event.type ?? "") * 100000 - i;
    const prev = rank.get(row.key);
    if (prev == null || score > prev) rank.set(row.key, score);
  });

  const unique = [...rank.entries()].sort((a, b) => b[1] - a[1]);
  const keptKeys = new Set(unique.slice(0, MAX_NODES).map(([key]) => key));
  const truncated = unique.length - keptKeys.size;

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
    if (nodes.size >= MAX_NODES && !keptKeys.has(row.key)) continue;
    nodes.set(nodeId, toNode(nodeId, row));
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

  for (const row of parsed) {
    const child = alias.get(row.event.id ?? "") ?? alias.get(row.key);
    if (!child || !nodes.has(child)) continue;
    const parent = row.event.parent ? alias.get(row.event.parent) : undefined;
    if (parent) addLink(parent, child, row.event.module || "found");
    else {
      const host = (row.event.host || "").toLowerCase();
      const hostId = host ? (alias.get(`dns:${host}`) ?? alias.get(`ip:${host}`)) : undefined;
      if (hostId && hostId !== child) addLink(hostId, child, "on");
    }
    for (const ip of row.event.resolved_hosts ?? []) {
      const ipId = alias.get(`ip:${ip.toLowerCase()}`);
      const dnsId = alias.get(row.key);
      if (ipId && dnsId) addLink(dnsId, ipId, "resolves");
    }
  }

  const findings = [...nodes.values()].filter((n) => n.kind === "finding").length;
  const noteParts = [`${nodes.size} nodes from ${records.length} events`];
  if (findings) noteParts.push(`${findings} findings`);
  if (collapsedUrls) {
    noteParts.push(
      collapsedUrls === 1
        ? "1 URL path folded into its origin"
        : `${collapsedUrls} URL paths folded into their origin`,
    );
  }
  if (distant) noteParts.push("hops beyond the target were left out");
  if (truncated > 0) noteParts.push(`${truncated} lower-priority events did not fit`);

  return {
    ok: true,
    note: noteParts.join(" · "),
    graph: {
      title: "Scan map",
      kicker: "BBOT events · drawn in Lattice",
      nodes: [...nodes.values()],
      links,
    },
  };
}

function collect(text: string): BbotEvent[] {
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const value = JSON.parse(text) as unknown;
      if (Array.isArray(value)) return value.filter(isEvent);
      if (isEvent(value)) return [value];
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
      const value = JSON.parse(trimmed) as unknown;
      if (isEvent(value)) out.push(value);
    } catch {
      /* skip bad lines */
    }
  }
  return out;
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

function priority(type: string): number {
  switch (type) {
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
    const cves = row.payload.cves;
    if (Array.isArray(cves) && cves.length) push("CVEs", cves.join(", "));
  }
  if (row.event.discovery_context) push("Context", clip(row.event.discovery_context, 180));
  const tags = (row.event.tags ?? []).map((tag) => tag.toLowerCase()).slice(0, 12);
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

function merge(node: GraphNode, row: Parsed): void {
  for (const tag of row.event.tags ?? []) {
    const value = tag.toLowerCase();
    if (!node.tags.includes(value) && node.tags.length < 12) node.tags.push(value);
  }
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
  if (type === "FINDING" && row.payload)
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
  if (type === "FINDING") return String(row.payload?.severity || "Finding");
  switch (type) {
    case "DNS_NAME":
      return "Hostname";
    case "IP_ADDRESS":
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
  if (type === "FINDING" && row.payload) {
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

function portFrom(value: string): number {
  const match = value.match(/:(\d{1,5})$/);
  return match ? Number(match[1]) : 0;
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

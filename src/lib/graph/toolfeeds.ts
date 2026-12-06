/**
 * JSON lines from httpx, nuclei (`-jsonl`) and naabu, as the BBOT events the map already
 * draws. Each record becomes the hosts, ports, web origin and findings it describes, so these
 * tools end up on the map the way a BBOT run does. A record that is none of these is left
 * for the BBOT reader (`toolEvents` says null).
 */
import { marksOf } from "@/lib/graph/lookalike";
import { hostKind } from "@/lib/graph/plainlist";

/** The BBOT event fields these readers fill in. */
export type ToolEvent = {
  type: string;
  id?: string;
  data: string | Record<string, unknown>;
  host?: string;
  port?: number;
  resolved_hosts?: string[];
  /** Where the name points, in BBOT's shape (httpx `-cname`). */
  dns_children?: { CNAME: string[] };
  parent?: string;
  tags?: string[];
  module: string;
  scope_distance: 0;
};

type Rec = Record<string, unknown>;

const MAX_IPS = 8;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const rec = (v: unknown): Rec | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined;
};
const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).map(str).filter(Boolean);

const hostKeyOf = (host: string): string =>
  hostKind(host) === "ip" ? `ip:${host}` : `dns:${host}`;

function cleanHost(value: string): string {
  return value
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

/** `https://a.example:8443/x` → its host and port, or null when it is not a web address. */
function webTarget(url: string): { host: string; port: number; origin: string } | null {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const u = new URL(url);
    const host = cleanHost(u.hostname);
    if (!hostKind(host)) return null;
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return { host, port, origin: `${u.protocol}//${u.host}`.toLowerCase() };
  } catch {
    return null;
  }
}

/** `a.example:443`, `192.0.2.1` or `[2001:db8::1]:443` → host and optional port. */
function hostPort(value: string): { host: string; port?: number } | null {
  const v = value.trim();
  const bracket = v.match(/^\[([0-9a-f:]+)\](?::(\d{1,5}))?$/i);
  if (bracket && hostKind(cleanHost(bracket[1])) === "ip") {
    return { host: cleanHost(bracket[1]), port: num(bracket[2]) };
  }
  const pair = v.match(/^([^:\s/]+):(\d{1,5})$/);
  if (pair && hostKind(cleanHost(pair[1])) && num(pair[2])) {
    return { host: cleanHost(pair[1]), port: num(pair[2]) };
  }
  const bare = cleanHost(v);
  return hostKind(bare) ? { host: bare } : null;
}

/** The host's own event, and an event for each address it resolves to. */
function hostEvents(
  host: string,
  ips: string[],
  module: string,
  cnames: string[] = [],
): ToolEvent[] {
  const out: ToolEvent[] = [];
  const addresses = [...new Set(ips.map(cleanHost).filter((ip) => hostKind(ip) === "ip"))]
    .filter((ip) => ip !== host)
    .slice(0, MAX_IPS);
  for (const ip of addresses) {
    out.push({ type: "IP_ADDRESS", data: ip, host: ip, scope_distance: 0, module });
  }
  const isIp = hostKind(host) === "ip";
  out.push({
    type: isIp ? "IP_ADDRESS" : "DNS_NAME",
    data: host,
    host,
    ...(!isIp && addresses.length ? { resolved_hosts: addresses } : {}),
    ...(!isIp && cnames.length ? { dns_children: { CNAME: cnames.slice(0, 4) } } : {}),
    scope_distance: 0,
    module,
  });
  return out;
}

function portEvent(host: string, port: number, module: string, udp = false): ToolEvent {
  return {
    type: udp ? "OPEN_UDP_PORT" : "OPEN_TCP_PORT",
    data: `${host}:${port}`,
    host,
    port,
    scope_distance: 0,
    module,
  };
}

const portKey = (host: string, port: number) => `port:${host}:${port}/tcp`;

function httpx(o: Rec): ToolEvent[] {
  if (o.failed === true) return [];
  const url = str(o.url);
  const target = webTarget(url);
  if (!target) return [];
  const { host, port, origin } = target;
  const ips = [...list(o.a), ...list(o.aaaa), str(o.host_ip), str(o.host)];
  const status = o.status_code ?? o["status-code"];
  const cnames = list(o.cname)
    .map(cleanHost)
    .filter((c) => hostKind(c) === "name");
  const events = hostEvents(host, ips, "httpx", cnames);
  events.push(portEvent(host, port, "httpx"));
  // Its certificate, page, favicon and TLS fingerprints, when httpx was asked for them.
  const marks = marksOf(o);
  events.push({
    type: "URL",
    data: {
      url,
      title: str(o.title) || undefined,
      status_code: typeof status === "number" ? status : undefined,
      cert_sha1: marks.cert,
      body_sha256: marks.page,
      favicon: marks.favicon,
      jarm: marks.jarm,
    },
    host,
    port,
    parent: portKey(host, port),
    scope_distance: 0,
    module: "httpx",
  });
  const techs = new Set([...list(o.tech), str(o.webserver)].filter(Boolean));
  for (const technology of [...techs].slice(0, 20)) {
    events.push({
      type: "TECHNOLOGY",
      data: { technology, host, url },
      host,
      port,
      parent: `web:${origin}`,
      scope_distance: 0,
      module: "httpx",
    });
  }
  return events;
}

const VULN_SEVERITIES = new Set(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);

function nuclei(o: Rec): ToolEvent[] {
  const templateId = str(o["template-id"]) || str(o.templateID) || str(o.template);
  if (!templateId) return [];
  const info = rec(o.info) ?? {};
  const matched = str(o["matched-at"]) || str(o.matched) || str(o.host);
  if (!matched) return [];
  const web = webTarget(matched) ?? webTarget(str(o.host));
  const hp = web ? { host: web.host, port: web.port } : hostPort(matched);
  if (!hp) return [];
  const name = str(info.name) || templateId;
  const raw = str(info.severity).toUpperCase();
  const severity = VULN_SEVERITIES.has(raw) ? raw : "INFO";
  const classification = rec(info.classification) ?? {};
  const cves = list(classification["cve-id"]).map((c) => c.toUpperCase());
  const url = webTarget(matched) ? matched : "";
  const events = hostEvents(hp.host, [str(o.ip)], "nuclei");
  if (hp.port) events.push(portEvent(hp.host, hp.port, "nuclei"));
  if (url && web) {
    events.push({
      type: "URL",
      data: { url },
      host: hp.host,
      port: hp.port,
      parent: hp.port ? portKey(hp.host, hp.port) : undefined,
      scope_distance: 0,
      module: "nuclei",
    });
  }
  const matcher = str(o["matcher-name"]);
  const at =
    url && web ? `web:${web.origin}` : hp.port ? portKey(hp.host, hp.port) : hostKeyOf(hp.host);
  events.push({
    type: severity === "INFO" ? "FINDING" : "VULNERABILITY",
    id: `finding:nuclei:${templateId}:${matched}${matcher ? `:${matcher}` : ""}`.toLowerCase(),
    data: {
      name,
      description: str(info.description) || name,
      severity,
      host: hp.host,
      url: url || undefined,
      template: templateId,
      matcher: matcher || undefined,
      cves: cves.length ? cves : undefined,
    },
    host: hp.host,
    port: hp.port,
    parent: at,
    tags: ["nuclei", ...list(info.tags).slice(0, 4)],
    scope_distance: 0,
    module: "nuclei",
  });
  return events;
}

function naabu(o: Rec): ToolEvent[] {
  const port = num(o.port);
  const ip = cleanHost(str(o.ip));
  const name = cleanHost(str(o.host));
  const where = hostKind(ip) === "ip" ? ip : hostKind(name) ? name : "";
  if (!port || !where) return [];
  const udp = /^udp$/i.test(str(o.protocol));
  // The scanned address holds the port; the name it was given for is a name for that address.
  const label =
    hostKind(where) === "ip" && name && name !== where && hostKind(name) === "name" ? name : "";
  const events = label ? hostEvents(label, [where], "naabu") : hostEvents(where, [], "naabu");
  events.push(portEvent(where, port, "naabu", udp));
  return events;
}

/**
 * The BBOT events one JSON record stands for, or null when it is not an httpx, nuclei or
 * naabu record. An empty list means it was one, but there is nothing to draw (a failed probe).
 */
export function toolEvents(value: unknown): ToolEvent[] | null {
  const o = rec(value);
  if (!o) return null;
  // BBOT's own events carry a type and data; nothing here does.
  if (typeof o.type === "string" && ("data" in o || "data_json" in o)) return null;
  if (typeof o["template-id"] === "string" || typeof o.templateID === "string") return nuclei(o);
  if (
    typeof o.url === "string" &&
    /^https?:\/\//i.test(o.url) &&
    ["status_code", "status-code", "title", "webserver", "content_length", "input", "tech"].some(
      (k) => k in o,
    )
  ) {
    return httpx(o);
  }
  if (num(o.port) && !("url" in o) && (typeof o.ip === "string" || typeof o.host === "string")) {
    return naabu(o);
  }
  return null;
}

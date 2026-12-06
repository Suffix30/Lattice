/**
 * "Worth a look": a short list of local rules that point at the hosts a person should open
 * first, each with its reason. Nothing here goes online; it reads the host table, the
 * exposure checks you already ran and what changed since the last run.
 */
import { own } from "@/lib/dict";
import type { MapHost } from "@/lib/graph/hosttable";
import { isPrivate } from "@/lib/scan/target";

export type Reason = {
  /** Which rule, for sorting and tests. */
  rule: string;
  text: string;
  /** How much it matters: higher first. */
  weight: number;
};

const REMOTE: Record<number, string> = {
  23: "Telnet",
  2323: "Telnet",
  3389: "Remote Desktop",
  5900: "VNC",
  5901: "VNC",
  5985: "WinRM",
  5986: "WinRM",
};
const DATABASE: Record<number, string> = {
  1433: "SQL Server",
  1521: "Oracle",
  3306: "MySQL",
  5432: "PostgreSQL",
  5984: "CouchDB",
  6379: "Redis",
  9042: "Cassandra",
  9200: "Elasticsearch",
  11211: "Memcached",
  27017: "MongoDB",
};
const SHARING: Record<number, string> = {
  21: "FTP",
  139: "NetBIOS",
  445: "SMB",
  2049: "NFS",
  873: "rsync",
};
const MANAGEMENT: Record<number, string> = {
  2375: "Docker API",
  2376: "Docker API",
  5601: "Kibana",
  6443: "Kubernetes API",
  8291: "MikroTik Winbox",
  8500: "Consul",
  9090: "a management console",
  10000: "Webmin",
  10250: "Kubelet",
  15672: "RabbitMQ admin",
};
const WEB_DEFAULT = new Set([80, 443]);

/** What a port is, when it is one worth noticing: remote access, a database, file sharing or a management interface. */
export function riskyPort(port: number): string | null {
  return REMOTE[port] ?? DATABASE[port] ?? SHARING[port] ?? MANAGEMENT[port] ?? null;
}
const LOGIN = /\b(log ?in|sign ?in|admin|administrator|dashboard|console|control panel|portal)\b/i;

/** Whether a host is reachable from outside: a public address, or a name not pinned to a private one. */
function exposed(h: MapHost): boolean {
  if (h.isIp) return !isPrivate(h.address);
  return !h.names.length || h.names.some((n) => !isPrivate(n));
}

function listed(ports: number[], table: Record<number, string>): string[] {
  return ports.filter((p) => table[p]).map((p) => `${table[p]} (${p})`);
}

export type LookContext = {
  /** Known CVEs per address, from exposure checks you ran. */
  vulns?: Record<string, string[]>;
  /** Addresses new since the last run, and those with new open ports. */
  fresh?: Set<string>;
  changed?: Set<string>;
  /** How many hosts have each port open, to spot the one that stands out. */
  portCounts?: Map<number, number>;
  hostCount?: number;
  /** Names that look open to subdomain takeover (takeover.ts). */
  takeover?: Set<string>;
  /** Addresses that may be the real server behind CDN names, with those names. */
  origins?: Map<string, string>;
};

/** Why a host is worth a look, most important first. Empty when nothing stands out. */
export function reasonsFor(h: MapHost, ctx: LookContext = {}): Reason[] {
  const out: Reason[] = [];
  const add = (rule: string, weight: number, text: string) => out.push({ rule, text, weight });
  const pub = exposed(h);

  const bad = h.findings.filter((f) => f.severity === "CRITICAL" || f.severity === "HIGH");
  if (bad.length)
    add(
      "finding-high",
      100,
      `${bad.length} high or critical ${bad.length === 1 ? "finding" : "findings"}`,
    );
  else if (h.findings.length)
    add("finding", 60, `${h.findings.length} ${h.findings.length === 1 ? "finding" : "findings"}`);

  const open = [h.address, ...h.names].find((n) => ctx.takeover?.has(n));
  if (open) add("takeover", 95, `${open} may be open to subdomain takeover`);

  const behind = ctx.origins?.get(h.address);
  if (behind) add("origin", 70, `May be the real server behind ${behind}`);

  const cves = own(ctx.vulns, h.address) ?? [];
  if (cves.length) add("cve", 90, `${cves.length} known ${cves.length === 1 ? "CVE" : "CVEs"}`);

  if (pub) {
    const remote = listed(h.ports, REMOTE);
    if (remote.length)
      add("remote", 80, `Remote access open to the internet: ${remote.join(", ")}`);
    const db = listed(h.ports, DATABASE);
    if (db.length) add("database", 85, `Database open to the internet: ${db.join(", ")}`);
    const share = listed(h.ports, SHARING);
    if (share.length) add("sharing", 70, `File sharing open to the internet: ${share.join(", ")}`);
  }
  const mgmt = listed(h.ports, MANAGEMENT);
  if (mgmt.length) add("management", pub ? 75 : 40, `Management interface: ${mgmt.join(", ")}`);

  const login = h.titles.find((t) => LOGIN.test(t));
  if (login) add("login", 50, `Login or admin page: “${login.slice(0, 60)}”`);

  const oddWeb = [
    ...new Set([
      ...h.web.map((u) => Number(u.match(/:(\d+)$/)?.[1] ?? 0)).filter((p) => p > 0),
      ...Object.entries(h.services)
        .filter(([, s]) => /http/i.test(s))
        .map(([p]) => Number(p)),
    ]),
  ].filter((p) => !WEB_DEFAULT.has(p));
  if (oddWeb.length)
    add("odd-web", 35, `Web server on an unusual port: ${oddWeb.sort((a, b) => a - b).join(", ")}`);

  if (ctx.fresh?.has(h.address)) add("new", 65, "New since the last run");
  else if (ctx.changed?.has(h.address)) add("changed", 45, "New open ports since the last run");

  if (ctx.portCounts && (ctx.hostCount ?? 0) >= 5) {
    const rare = h.ports.filter((p) => ctx.portCounts!.get(p) === 1);
    if (rare.length)
      add(
        "rare",
        25,
        `The only host with ${rare.length === 1 ? "port" : "ports"} ${rare.join(", ")} open`,
      );
  }
  return out.sort((a, b) => b.weight - a.weight);
}

/** How many hosts have each port open. */
export function countPorts(hosts: MapHost[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const h of hosts) for (const p of h.ports) counts.set(p, (counts.get(p) ?? 0) + 1);
  return counts;
}

/** A host's score: its reasons' weights added up. */
export function scoreOf(reasons: Reason[]): number {
  return reasons.reduce((n, r) => n + r.weight, 0);
}

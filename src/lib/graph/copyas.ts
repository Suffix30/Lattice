/**
 * "Copy as": the hosts on the map as a plain list for the next tool, one entry per line:
 * names and addresses, addresses only, host:port pairs, web addresses, or a ready nmap command.
 * Hosts marked out of scope are left out unless asked for, and the caption says how many.
 */
import { snapshotFromGraph } from "@/lib/monitor/snapshot";
import type { ScopeMap } from "@/lib/graph/scope";
import type { GraphData } from "@/lib/graph/types";
import type { GeoHost } from "@/lib/geo/types";

export type CopyKind = "hosts" | "ips" | "hostports" | "urls" | "nmap";

export const COPY_KINDS: Array<{ id: CopyKind; label: string; hint: string }> = [
  { id: "hosts", label: "Hosts", hint: "Names and addresses, one per line" },
  { id: "ips", label: "IP addresses", hint: "Addresses only" },
  { id: "hostports", label: "host:port", hint: "Every open port on every host" },
  { id: "urls", label: "URLs", hint: "Web sites found, one per line" },
  { id: "nmap", label: "nmap command", hint: "A service scan of these hosts and ports" },
];

export type CopyResult = {
  text: string;
  /** Entries in `text`. */
  count: number;
  /** Entries left out because they are marked out of scope. */
  outOfScope: number;
  /** Entries left out because their text has characters that don't belong in a name. */
  unsafe: number;
};

/** What a name, address or URL from a scan may contain to be pasted into a terminal as it is. */
const SAFE_HOST = /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,252}$/;
const SAFE_URL = /^https?:\/\/[A-Za-z0-9._:[\]-]+(\/[A-Za-z0-9._~%/-]*)?$/;
const IP = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]+)$/i;

/** More hosts than this and the nmap command reads them from a list on its own input. */
const INLINE_HOSTS = 40;

type Row = { address: string; ports: number[] };

/** Every host on the map, merged with the located ones, with its open ports. */
function rowsOf(graph: GraphData, geo: GeoHost[]): Row[] {
  const rows = new Map<string, Set<number>>();
  const snap = snapshotFromGraph(graph, "copy");
  for (const [address, h] of Object.entries(snap.hosts)) rows.set(address, new Set(h.ports));
  for (const h of geo) {
    // Your own connection and addresses you looked up are not part of the scan.
    if (h.lookup) continue;
    const ports = rows.get(h.ip) ?? new Set<number>();
    for (const p of h.ports) ports.add(p);
    rows.set(h.ip, ports);
  }
  return [...rows.entries()].map(([address, ports]) => ({
    address,
    ports: [...ports].sort((a, b) => a - b),
  }));
}

/** The host of a web address, for checking it against the scope marks. */
function urlHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "";
  }
}

export function copyAs(
  kind: CopyKind,
  graph: GraphData,
  geo: GeoHost[],
  scope: ScopeMap,
  includeOut = false,
): CopyResult {
  const isOut = (address: string) =>
    scope[address.toLowerCase()] === "out" || scope[address] === "out";
  let outOfScope = 0;
  let unsafe = 0;

  /** Keep what is in scope and safe to paste; count the rest. */
  const keep = <T>(items: T[], host: (t: T) => string, safe: (t: T) => boolean): T[] =>
    items.filter((item) => {
      if (!safe(item)) {
        unsafe += 1;
        return false;
      }
      if (!includeOut && isOut(host(item))) {
        outOfScope += 1;
        return false;
      }
      return true;
    });

  const done = (lines: string[]): CopyResult => ({
    text: lines.join("\n"),
    count: lines.length,
    outOfScope,
    unsafe,
  });

  if (kind === "urls") {
    const urls = [
      ...new Set(
        graph.nodes
          .filter((n) => n.kind === "web" && n.id.startsWith("web:"))
          .map((n) => n.id.slice(4)),
      ),
    ].sort();
    return done(keep(urls, urlHost, (u) => SAFE_URL.test(u)));
  }

  const rows = rowsOf(graph, geo);
  const hosts = keep(
    rows,
    (r) => r.address,
    (r) => SAFE_HOST.test(r.address),
  );

  if (kind === "hosts") return done(hosts.map((r) => r.address).sort());
  if (kind === "ips")
    return done(
      hosts
        .filter((r) => IP.test(r.address))
        .map((r) => r.address)
        .sort(),
    );
  if (kind === "hostports") {
    return done(
      hosts.flatMap((r) =>
        r.ports.map((p) => `${r.address.includes(":") ? `[${r.address}]` : r.address}:${p}`),
      ),
    );
  }

  // nmap: the hosts, and the ports found open on any of them (the top ports when none are known).
  const addresses = hosts.map((r) => r.address).sort();
  if (!addresses.length) return done([]);
  const ports = [...new Set(hosts.flatMap((r) => r.ports))].sort((a, b) => a - b);
  const options = `nmap -sV -Pn ${ports.length ? `-p ${ports.join(",")}` : "--top-ports 200"}`;
  const command =
    addresses.length <= INLINE_HOSTS
      ? `${options} -- ${addresses.join(" ")}`
      : `printf '%s\\n' ${addresses.join(" ")} | ${options} -iL -`;
  return { text: command, count: addresses.length, outOfScope, unsafe };
}

/** "37 hosts copied · 4 out of scope left out", for under the menu. */
export function copyCaption(kind: CopyKind, r: CopyResult, includeOut: boolean): string {
  const noun: Record<CopyKind, [string, string]> = {
    hosts: ["host", "hosts"],
    ips: ["IP address", "IP addresses"],
    hostports: ["host:port pair", "host:port pairs"],
    urls: ["URL", "URLs"],
    nmap: ["host in the command", "hosts in the command"],
  };
  const parts = [`${r.count} ${noun[kind][r.count === 1 ? 0 : 1]}`];
  if (r.outOfScope) parts.push(`${r.outOfScope} out of scope left out`);
  else if (includeOut) parts.push("out-of-scope included");
  if (r.unsafe) parts.push(`${r.unsafe} skipped for odd characters`);
  return parts.join(" · ");
}

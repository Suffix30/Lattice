/** Builders for BBOT output.json text, for tests. Only reserved example names and addresses. */

export type FixtureEvent = Record<string, unknown>;

let counter = 0;
const nextId = (type: string) => `${type}:${(++counter).toString(16).padStart(40, "0")}`;

export function dns(
  name: string,
  opts: { distance?: number; resolved?: string[]; cname?: string } = {},
): FixtureEvent {
  // A name that points elsewhere carries the target in dns_children, as BBOT 2 writes it.
  const children = opts.cname
    ? {
        dns_children: {
          CNAME: [opts.cname],
          ...(opts.resolved?.length ? { A: opts.resolved } : {}),
        },
      }
    : {};
  return {
    type: "DNS_NAME",
    ...children,
    id: nextId("DNS_NAME"),
    data: name,
    host: name,
    resolved_hosts: opts.resolved ?? [],
    scope_distance: opts.distance ?? 0,
    module: "fixture",
    tags: [],
  };
}

export function ip(address: string, opts: { distance?: number } = {}): FixtureEvent {
  return {
    type: "IP_ADDRESS",
    id: nextId("IP_ADDRESS"),
    data: address,
    host: address,
    scope_distance: opts.distance ?? 0,
    module: "fixture",
    tags: [],
  };
}

export function port(
  host: string,
  number: number,
  opts: { distance?: number; udp?: boolean } = {},
): FixtureEvent {
  return {
    type: opts.udp ? "OPEN_UDP_PORT" : "OPEN_TCP_PORT",
    id: nextId("PORT"),
    data: `${host}:${number}`,
    host,
    port: number,
    scope_distance: opts.distance ?? 0,
    module: "fixture",
    tags: [],
  };
}

/** A BBOT FINDING (or VULNERABILITY, with a severity) on a host. */
export function finding(
  host: string,
  description: string,
  opts: { distance?: number; severity?: string; vuln?: boolean; url?: string } = {},
): FixtureEvent {
  const type = opts.vuln ? "VULNERABILITY" : "FINDING";
  return {
    type,
    id: nextId(type),
    data: {
      host,
      description,
      ...(opts.severity ? { severity: opts.severity } : {}),
      ...(opts.url ? { url: opts.url } : {}),
    },
    host,
    scope_distance: opts.distance ?? 0,
    module: "fixture",
    tags: [],
  };
}

export function url(address: string, opts: { distance?: number } = {}): FixtureEvent {
  return {
    type: "URL",
    id: nextId("URL"),
    data: address,
    host: new URL(address).hostname,
    scope_distance: opts.distance ?? 0,
    module: "fixture",
    tags: [],
  };
}

export function tech(
  host: string,
  technology: string,
  opts: { distance?: number } = {},
): FixtureEvent {
  return {
    type: "TECHNOLOGY",
    id: nextId("TECHNOLOGY"),
    data: { host, technology, url: `https://${host}/` },
    host,
    scope_distance: opts.distance ?? 0,
    module: "fixture",
    tags: [],
  };
}

export function scan(
  status: string,
  opts: { id?: string; seeds?: string[]; name?: string } = {},
): FixtureEvent {
  const id = opts.id ?? "SCAN:run-1";
  return {
    type: "SCAN",
    id,
    data: {
      id,
      name: opts.name ?? "fixture_scan",
      status,
      target: { seeds: opts.seeds ?? ["example.com"], target: opts.seeds ?? ["example.com"] },
      preset: { flags: ["subdomain-enum"] },
    },
    scope_distance: 0,
    module: "TARGET",
  };
}

/** A complete scan file: opening SCAN event, the events, and the closing one. */
export function run(
  events: FixtureEvent[],
  opts: { id?: string; seeds?: string[]; status?: string | null } = {},
): string {
  const lines = [scan("RUNNING", opts), ...events];
  if (opts.status !== null) lines.push(scan(opts.status ?? "FINISHED", opts));
  return lines.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

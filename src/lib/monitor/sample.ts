/**
 * A made-up target with three runs, so a first-time visitor can see changes and rings in
 * seconds, without a scanner. Every name ends in .example and every address is from the
 * ranges reserved for documentation.
 */

type Host = { name: string; ip: string; ports: number[] };

const TARGET = "northwind.example";

const RUN_1: Host[] = [
  { name: "northwind.example", ip: "192.0.2.10", ports: [443] },
  { name: "www.northwind.example", ip: "192.0.2.10", ports: [80, 443] },
  { name: "api.northwind.example", ip: "192.0.2.11", ports: [443] },
  { name: "mail.northwind.example", ip: "192.0.2.20", ports: [25, 993] },
  { name: "vpn.northwind.example", ip: "192.0.2.30", ports: [443] },
  { name: "ftp.northwind.example", ip: "198.51.100.7", ports: [21] },
];

// Run 2: a staging site appears, and the API opens a second port.
const RUN_2: Host[] = [
  ...RUN_1.map((h) => (h.name.startsWith("api.") ? { ...h, ports: [443, 8443] } : h)),
  { name: "staging.northwind.example", ip: "192.0.2.40", ports: [443, 8080] },
];

// Run 3: the FTP host is gone, staging closes 8080, and a build server shows up.
const RUN_3: Host[] = [
  ...RUN_2.filter((h) => !h.name.startsWith("ftp.")).map((h) =>
    h.name.startsWith("staging.") ? { ...h, ports: [443] } : h,
  ),
  { name: "jenkins.northwind.example", ip: "192.0.2.41", ports: [8080] },
];

function scanEvent(id: string, status: string) {
  return {
    type: "SCAN",
    id,
    data: {
      id,
      name: "northwind_sample",
      status,
      target: { seeds: [TARGET], target: [TARGET] },
      preset: { flags: ["subdomain-enum"] },
    },
    scope_distance: 0,
    module: "TARGET",
  };
}

function runText(n: number, hosts: Host[]): string {
  const id = `SCAN:northwind-sample-${n}`;
  const events: unknown[] = [scanEvent(id, "RUNNING")];
  const seen = new Set<string>();
  for (const h of hosts) {
    events.push({
      type: "DNS_NAME",
      id: `DNS_NAME:${h.name}`,
      data: h.name,
      host: h.name,
      resolved_hosts: [h.ip],
      scope_distance: 0,
      module: "sample",
      tags: [],
    });
    if (!seen.has(h.ip)) {
      seen.add(h.ip);
      events.push({
        type: "IP_ADDRESS",
        id: `IP_ADDRESS:${h.ip}`,
        data: h.ip,
        host: h.ip,
        scope_distance: 0,
        module: "sample",
        tags: [],
      });
    }
    for (const port of h.ports) {
      events.push({
        type: "OPEN_TCP_PORT",
        id: `OPEN_TCP_PORT:${h.name}:${port}`,
        data: `${h.name}:${port}`,
        host: h.name,
        port,
        scope_distance: 0,
        module: "sample",
        tags: [],
      });
    }
  }
  events.push(scanEvent(id, "FINISHED"));
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

/** The three runs, oldest first, as BBOT output.json text. */
export function sampleRuns(): string[] {
  return [runText(1, RUN_1), runText(2, RUN_2), runText(3, RUN_3)];
}

export const SAMPLE_TARGET = TARGET;

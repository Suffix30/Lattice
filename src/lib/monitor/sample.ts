/**
 * A made-up target with five weekly runs, so a first-time visitor can see changes, rings
 * and the time slider in seconds, without a scanner. Every name ends in .example and every
 * address is from the ranges reserved for documentation.
 */
import type { GeoHost } from "@/lib/geo/types";
import { applyRun, emptyInventory, readRun } from "@/lib/monitor/inventory";
import { eventsForRecords, modelFrom, type TimeRecord } from "@/lib/monitor/timeline";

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

// Run 4: the mail host opens submission. The FTP host is still missing, which makes two
// runs without it: it is declared gone.
const RUN_4: Host[] = RUN_3.map((h) =>
  h.name.startsWith("mail.") ? { ...h, ports: [25, 587, 993] } : h,
);

// Run 5: a monitoring host appears and the API closes its second port.
const RUN_5: Host[] = [
  ...RUN_4.map((h) => (h.name.startsWith("api.") ? { ...h, ports: [443] } : h)),
  { name: "grafana.northwind.example", ip: "192.0.2.42", ports: [3000] },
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

const RUNS: Host[][] = [RUN_1, RUN_2, RUN_3, RUN_4, RUN_5];

/** The five runs, oldest first, as BBOT output.json text. */
export function sampleRuns(): string[] {
  return RUNS.map((hosts, i) => runText(i + 1, hosts));
}

const WEEK = 7 * 86_400_000;

/** When the sample's runs happened: one a week, the last one now. */
export const sampleTimes = (now: number): number[] =>
  RUNS.map((_, i) => now - (RUNS.length - 1 - i) * WEEK);

// Made-up places for the made-up addresses, so the globe has something to show. Nothing
// here says where an address really is.
const SPOTS: Record<string, [number, number, string, string]> = {
  "192.0.2.10": [50.11, 8.68, "Frankfurt", "DE"],
  "192.0.2.11": [52.37, 4.9, "Amsterdam", "NL"],
  "192.0.2.20": [53.35, -6.26, "Dublin", "IE"],
  "192.0.2.30": [51.51, -0.13, "London", "GB"],
  "198.51.100.7": [1.35, 103.82, "Singapore", "SG"],
  "192.0.2.40": [48.86, 2.35, "Paris", "FR"],
  "192.0.2.41": [59.33, 18.07, "Stockholm", "SE"],
  "192.0.2.42": [40.42, -3.7, "Madrid", "ES"],
};

export type SampleTimeline = {
  /** Run times, oldest first. */
  runs: number[];
  records: Record<string, TimeRecord>;
  /** The latest run's events plus those of the hosts it no longer has: the full set. */
  text: string;
  /** Where the sample's addresses sit on the globe (invented). */
  geo: GeoHost[];
};

/** The sample's history as the slider needs it, built by the same rules a real watch uses. */
export function sampleTimeline(now: number): SampleTimeline {
  const runs = sampleTimes(now);
  const texts = sampleRuns();
  const inv = emptyInventory();
  texts.forEach((t, i) => applyRun(inv, readRun(t), { at: runs[i], quiet: true }));

  const byIp = new Map<string, { name: string; ports: Set<number> }>();
  for (const hosts of RUNS) {
    for (const h of hosts) {
      const cur = byIp.get(h.ip) ?? { name: h.name, ports: new Set<number>() };
      for (const p of h.ports) cur.ports.add(p);
      byIp.set(h.ip, cur);
    }
  }
  const geo: GeoHost[] = [];
  for (const [address, { name, ports }] of byIp) {
    const spot = SPOTS[address];
    if (!spot) continue;
    geo.push({
      id: `geo:${address}`,
      ip: address,
      lat: spot[0],
      lon: spot[1],
      label: name,
      city: spot[2],
      country: spot[3],
      ports: [...ports].sort((a, b) => a - b),
      notes: ["A made-up place for a made-up address."],
    });
  }
  return {
    runs,
    records: modelFrom(inv, runs),
    text: texts[texts.length - 1] + eventsForRecords(inv, (r) => r.misses > 0),
    geo,
  };
}

export const SAMPLE_TARGET = TARGET;

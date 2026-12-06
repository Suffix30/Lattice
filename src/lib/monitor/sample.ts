/**
 * A made-up target with five weekly runs, so a first-time visitor can see changes, rings
 * and the time slider in seconds, without a scanner. Every name ends in .example and every
 * address is from the ranges reserved for documentation.
 */
import type { GeoHost } from "@/lib/geo/types";
import { applyRun, emptyInventory, readRun } from "@/lib/monitor/inventory";
import { eventsForRecords, modelFrom, type TimeRecord } from "@/lib/monitor/timeline";

/** A host; one with a CNAME points at a hosting service, and has no address once the site there is deleted. */
type Host = {
  /** The host name; for an address no name points at, the address itself. */
  name: string;
  ip?: string;
  ports: number[];
  cname?: string;
  /** BBOT tags, such as the CDN a name sits behind. */
  tags?: string[];
  /** A web page it serves, with what httpx would say of it. */
  site?: Site;
  /** Something a scanner found on it. */
  finding?: { severity: string; name: string; description: string };
};

type Site = { port: number; title: string; favicon: string };

// The build server and a second one that turns up later are the same product, same favicon
// and title: what was found on the first is worth trying on the second (variant hunting).
const JENKINS: Site = { port: 8080, title: "Dashboard [Jenkins]", favicon: "81586312" };

// Made-up certificate fingerprints. The API and staging share one (a wildcard certificate),
// and the shop behind the CDN shares its own with an address that answers outside the CDN.
const CERTS: Record<string, string> = {
  "api.northwind.example": "5c1f0e9a7b3d2c4e6f8a1b0c9d2e3f4a5b6c7d8e",
  "staging.northwind.example": "5c1f0e9a7b3d2c4e6f8a1b0c9d2e3f4a5b6c7d8e",
  "shop.northwind.example": "a9e4c27d1f05b8336e0d4c9a2b71f8e5d3c6a0b4",
  "198.51.100.23": "a9e4c27d1f05b8336e0d4c9a2b71f8e5d3c6a0b4",
};

// Made-up names on the services' own domains: a service is known only by its domain.
const PROMO_APP = "northwind-promo-example.herokuapp.com";
const DOCS_SITE = "northwind-docs-example.github.io";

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
  {
    name: "jenkins.northwind.example",
    ip: "192.0.2.41",
    ports: [8080],
    site: JENKINS,
    finding: {
      severity: "HIGH",
      name: "Jenkins script console without login",
      description: "/script answered 200 without a session.",
    },
  },
];

// Run 4: the mail host opens submission. The FTP host is still missing, which makes two
// runs without it: it is declared gone. A promo site on Heroku and docs on GitHub Pages appear.
const RUN_4: Host[] = [
  ...RUN_3.map((h) => (h.name.startsWith("mail.") ? { ...h, ports: [25, 587, 993] } : h)),
  { name: "promo.northwind.example", ip: "203.0.113.50", ports: [443], cname: PROMO_APP },
  { name: "docs.northwind.example", ip: "203.0.113.60", ports: [443], cname: DOCS_SITE },
];

// Run 5: a monitoring host appears and the API closes its second port. A shop goes live
// behind a CDN, and the server behind it answers on its own address too. The promo app was
// deleted on Heroku but its name still points there: open to takeover.
const RUN_5: Host[] = [
  ...RUN_4.map((h) =>
    h.name.startsWith("api.")
      ? { ...h, ports: [443] }
      : h.name.startsWith("promo.")
        ? { name: h.name, ports: [], cname: PROMO_APP }
        : h,
  ),
  { name: "grafana.northwind.example", ip: "192.0.2.42", ports: [3000] },
  { name: "build.northwind.example", ip: "192.0.2.43", ports: [8080], site: JENKINS },
  { name: "shop.northwind.example", ip: "192.0.2.60", ports: [443], tags: ["cdn-cloudflare"] },
  { name: "198.51.100.23", ip: "198.51.100.23", ports: [443] },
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
    // BBOT lists where a name points with its addresses, and the CNAME on its own.
    const children = h.cname ? { CNAME: [h.cname], ...(h.ip ? { A: [h.ip] } : {}) } : null;
    const named = h.name !== h.ip;
    if (named)
      events.push({
        type: "DNS_NAME",
        id: `DNS_NAME:${h.name}`,
        data: h.name,
        host: h.name,
        resolved_hosts: [h.ip, h.cname].filter(Boolean),
        ...(children ? { dns_children: children } : {}),
        scope_distance: 0,
        module: "sample",
        tags: [
          ...(h.tags ?? []),
          ...(h.cname ? ["cname-record", ...(h.ip ? [] : ["a-error"])] : []),
        ],
      });
    const cert = CERTS[h.name];
    if (cert && h.ports.includes(443)) {
      events.push({
        type: "URL",
        id: `URL:https://${h.name}/`,
        data: { url: `https://${h.name}/`, status_code: 200, cert_sha1: cert },
        host: h.name,
        port: 443,
        parent: `OPEN_TCP_PORT:${h.name}:443`,
        scope_distance: 0,
        module: "sample",
        tags: ["status-200"],
      });
    }
    if (h.site && h.ports.includes(h.site.port)) {
      const url = `http://${h.name}:${h.site.port}/`;
      events.push({
        type: "URL",
        id: `URL:${url}`,
        data: { url, status_code: 200, title: h.site.title, favicon: h.site.favicon },
        host: h.name,
        port: h.site.port,
        parent: `OPEN_TCP_PORT:${h.name}:${h.site.port}`,
        scope_distance: 0,
        module: "sample",
        tags: ["status-200"],
      });
    }
    if (h.finding) {
      events.push({
        type: "VULNERABILITY",
        id: `VULNERABILITY:${h.name}:${h.finding.name}`,
        data: { host: h.name, ...h.finding },
        host: h.name,
        parent: `DNS_NAME:${h.name}`,
        scope_distance: 0,
        module: "sample",
        tags: [],
      });
    }
    if (h.ip && !seen.has(h.ip)) {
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
  "192.0.2.43": [45.46, 9.19, "Milan", "IT"],
  "198.51.100.23": [52.52, 13.4, "Berlin", "DE"],
  "192.0.2.60": [47.37, 8.54, "Zurich", "CH"],
  "203.0.113.50": [39.04, -77.49, "Ashburn", "US"],
  "203.0.113.60": [37.77, -122.42, "San Francisco", "US"],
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
      if (!h.ip) continue;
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

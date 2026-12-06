/**
 * Variant hunting: from a host where you found something, the hosts in every program you have
 * saved that look built the same way: the same favicon, front page or certificate, the same
 * software at the same version, the same page title. A bug in one copy of a product is often
 * in every copy, and the copy in another program is a finding nobody has reported there yet.
 *
 * What is compared is what the runs already hold (see snapshot.ts): nothing goes online.
 */
import type { LookKind } from "@/lib/graph/lookalike";
import type { HostState, Snapshot } from "@/lib/monitor/snapshot";

export type SignalKind = LookKind | "software" | "product" | "title";

/** One thing a host can share with another. */
export type Signal = { kind: SignalKind; value: string };

/** How much a match of each kind says. A product without its version says little alone. */
export const SIGNAL_WEIGHT: Record<SignalKind, number> = {
  page: 5,
  favicon: 4,
  cert: 4,
  software: 4,
  title: 2,
  jarm: 1,
  product: 1,
};

export const SIGNAL_NOUN: Record<SignalKind, string> = {
  page: "front page",
  favicon: "favicon",
  cert: "certificate",
  software: "software",
  title: "page title",
  jarm: "TLS setup",
  product: "product",
};

/** A host needs at least this much in common to be listed: a product or a JARM alone isn't. */
export const MIN_SCORE = 2;
export const MAX_HITS = 100;

/** What nmap names a port when it knows no product: says nothing about the build. */
const BARE_SERVICES = new Set([
  "http",
  "https",
  "http-proxy",
  "http-alt",
  "ssl/http",
  "ssl/https",
  "ssh",
  "ftp",
  "smtp",
  "submission",
  "pop3",
  "imap",
  "domain",
  "telnet",
  "tcpwrapped",
  "unknown",
  "ssl",
  "tls",
]);

/** Titles every default or error page has: two hosts sharing one have nothing in common. */
const BARE_TITLES = new Set([
  "403 forbidden",
  "404 not found",
  "not found",
  "forbidden",
  "error",
  "access denied",
  "301 moved permanently",
  "302 found",
  "document moved",
  "object moved",
  "bad request",
  "400 bad request",
  "502 bad gateway",
  "503 service unavailable",
  "service unavailable",
  "welcome to nginx!",
  "it works!",
  "index of /",
  "apache2 ubuntu default page: it works",
  "iis windows server",
  "just a moment...",
  "attention required! | cloudflare",
  "redirecting",
  "loading...",
  "home",
  "login",
]);

const tidy = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * What a service line says: "Apache httpd 2.4.49 ((Unix))" → the product "apache httpd" and
 * the software "apache httpd 2.4.49". A bare protocol name gives neither.
 */
export function softwareOf(service: string): { product: string; software?: string } | null {
  const line = tidy(service).slice(0, 120);
  if (!line || BARE_SERVICES.has(line)) return null;
  const words = line.split(" ");
  const at = words.findIndex((w) => /^v?\d/.test(w));
  const product = (at < 0 ? words : words.slice(0, at)).join(" ").replace(/[\s:/-]+$/, "");
  if (!product || BARE_SERVICES.has(product)) return null;
  const version = at < 0 ? "" : words[at].replace(/^v/, "").replace(/[,;)]+$/, "");
  return /\d/.test(version) ? { product, software: `${product} ${version}` } : { product };
}

const strings = (v: unknown, max: number): string[] =>
  Array.isArray(v)
    ? v
        .filter((s): s is string => typeof s === "string" && s.length > 0 && s.length <= 300)
        .slice(0, max)
    : [];

/** Everything about a host that another host could share, once each. */
export function signalsOf(host: Pick<HostState, "services" | "marks" | "titles">): Signal[] {
  const out = new Map<string, Signal>();
  const add = (kind: SignalKind, value: string) => {
    if (value) out.set(`${kind}\u0000${value}`, { kind, value });
  };
  const marks = host.marks && typeof host.marks === "object" ? host.marks : {};
  for (const kind of ["page", "favicon", "cert", "jarm"] as const) {
    for (const v of strings(marks[kind], 8)) add(kind, v.toLowerCase());
  }
  const services = host.services && typeof host.services === "object" ? host.services : {};
  for (const s of Object.values(services)) {
    if (typeof s !== "string") continue;
    const sw = softwareOf(s);
    if (!sw) continue;
    add("product", sw.product);
    if (sw.software) add("software", sw.software);
  }
  for (const t of strings(host.titles, 8)) {
    const title = tidy(t).slice(0, 200);
    if (title.length >= 3 && !BARE_TITLES.has(title)) add("title", title);
  }
  return [...out.values()];
}

const keyOf = (s: Signal) => `${s.kind}\u0000${s.value}`;
const titleOfFinding = (f: string) => f.slice(f.indexOf("|") + 1).toLowerCase();

/** One host in one program's latest run, ready to compare. */
export type PrintedHost = {
  /** Where it was seen: the program (a project's name) or the history's title. */
  program: string;
  /** The history it is in, or "" for the map on screen. */
  history: string;
  at: number;
  address: string;
  label: string;
  signals: Signal[];
  /** Its findings' titles, lower-case, to tell where the same thing was already found. */
  findings: string[];
};

/** The hosts of a run, printed. */
export function printRun(snap: Snapshot, program: string, history = snap.target): PrintedHost[] {
  const hosts = snap.hosts && typeof snap.hosts === "object" ? snap.hosts : {};
  const out: PrintedHost[] = [];
  for (const [address, h] of Object.entries(hosts)) {
    if (!h || typeof h !== "object") continue;
    const signals = signalsOf(h);
    if (!signals.length) continue;
    out.push({
      program,
      history,
      at: snap.at,
      address,
      label: typeof h.label === "string" ? h.label : address,
      signals,
      findings: strings(h.findings, 200).map(titleOfFinding),
    });
  }
  return out;
}

/**
 * The newest run of each history, one per history: runs a project saved and runs this browser
 * holds can be the same history twice, and then the newer copy is kept.
 */
export function newestRuns(
  sources: Array<{ program: string; histories: Record<string, Snapshot[]> }>,
): Array<{ program: string; snap: Snapshot }> {
  const best = new Map<string, { program: string; snap: Snapshot }>();
  for (const { program, histories } of sources) {
    for (const [key, list] of Object.entries(histories)) {
      if (!Array.isArray(list) || !list.length) continue;
      const snap = list.reduce((a, b) => (b.at > a.at ? b : a));
      const had = best.get(key);
      if (!had || snap.at > had.snap.at) best.set(key, { program, snap });
    }
  }
  return [...best.values()];
}

export type VariantHit = {
  program: string;
  history: string;
  at: number;
  address: string;
  label: string;
  score: number;
  /** What it shares with the host searched from, strongest first. */
  shared: Signal[];
  /** It already has a finding of the same name: found there too, not a new lead. */
  alreadyFound: boolean;
};

export type VariantSearch = {
  hits: VariantHit[];
  /** How many hosts in all carry each signal searched with: a big number is a common build. */
  carriers: Record<string, number>;
  /** How many programs' runs and hosts were looked through. */
  runs: number;
  hosts: number;
  /** Hits past MAX_HITS that were left out. */
  more: number;
};

/** A signal shared by many hosts says less: the tenth nginx 1.18.0 is not much of a match. */
function rarity(carriers: number): number {
  return Math.min(1, 2 / Math.sqrt(Math.max(1, carriers)));
}

/**
 * The hosts that share enough with `from` to be worth trying the same thing on. `from`'s own
 * entry (same history and address) is left out; `findings` are the titles of what was found on
 * `from`, so a host that already has one is told apart.
 */
export function findVariants(
  from: { signals: Signal[]; findings: string[]; history: string; address: string },
  hosts: PrintedHost[],
  runs: number,
): VariantSearch {
  const want = new Map(from.signals.map((s) => [keyOf(s), s]));
  const carriers: Record<string, number> = {};
  for (const k of want.keys()) carriers[k] = 0;
  const matched: Array<{ host: PrintedHost; shared: Signal[] }> = [];
  for (const host of hosts) {
    if (host.history === from.history && host.address === from.address) continue;
    const shared = host.signals.filter((s) => want.has(keyOf(s)));
    if (!shared.length) continue;
    for (const s of shared) carriers[keyOf(s)] += 1;
    matched.push({ host, shared });
  }
  const findings = new Set(from.findings.map((f) => f.toLowerCase()));
  const hits: VariantHit[] = [];
  for (const { host, shared } of matched) {
    // Software at a version says all a product name would: count the product once.
    const versioned = new Set(
      shared.filter((s) => s.kind === "software").map((s) => s.value.replace(/ \S+$/, "")),
    );
    const counted = shared.filter((s) => !(s.kind === "product" && versioned.has(s.value)));
    const score = counted.reduce(
      (n, s) => n + SIGNAL_WEIGHT[s.kind] * rarity(carriers[keyOf(s)] + 1),
      0,
    );
    if (score < MIN_SCORE) continue;
    hits.push({
      program: host.program,
      history: host.history,
      at: host.at,
      address: host.address,
      label: host.label,
      score: Math.round(score * 10) / 10,
      shared: counted.sort((a, b) => SIGNAL_WEIGHT[b.kind] - SIGNAL_WEIGHT[a.kind]),
      alreadyFound: host.findings.some((f) => findings.has(f)),
    });
  }
  hits.sort(
    (a, b) =>
      Number(a.alreadyFound) - Number(b.alreadyFound) ||
      b.score - a.score ||
      a.program.localeCompare(b.program) ||
      a.address.localeCompare(b.address),
  );
  return {
    hits: hits.slice(0, MAX_HITS),
    carriers,
    runs,
    hosts: hosts.length,
    more: Math.max(0, hits.length - MAX_HITS),
  };
}

/** How to say a signal: "software apache httpd 2.4.49", "favicon -1840324437". */
export function signalText(s: Signal): string {
  const v =
    s.kind === "page" || s.kind === "cert" || s.kind === "jarm"
      ? s.value.slice(0, 12) + "…"
      : s.value;
  return `${SIGNAL_NOUN[s.kind]} ${v}`;
}

export const signalKey = keyOf;

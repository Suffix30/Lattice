/**
 * The lookups behind duplicate risk (freshness.ts), run only when asked. Nothing here contacts
 * a target: each name goes to crt.sh (Certificate Transparency, or Cert Spotter when crt.sh
 * doesn't answer) and the Internet Archive, each
 * public address to Shodan's InternetDB, and the public bounty program lists are downloaded
 * from GitHub (that download sends nothing). Answers are kept in the data folder for a week,
 * so the page and a connected AI tool can read them again without asking anyone.
 */
import { join } from "node:path";
import {
  FRESH_TTL,
  MAX_FRESH_NAMES,
  listedIn,
  readLists,
  sharedAddress,
  type FreshCheck,
  type FreshReport,
  type FreshSignals,
  type PublicLists,
  type Seen,
} from "@/lib/graph/freshness";
import { dataDir, readJson, writeJson } from "@/lib/monitor/disk.server";
import { isPublicIp } from "@/lib/scan/target";

const HEADERS = { "User-Agent": "Lattice", Accept: "application/json, text/plain, */*" };
const LISTS = "https://raw.githubusercontent.com/arkadiyt/bounty-targets-data/main/data";
const LISTS_TTL = 24 * 3600_000;
/** Lookups at once, per source. crt.sh and the Archive both slow down past a few. */
const AT_ONCE = 4;
const KEEP = 30 * 24 * 3600_000;
const MAX_KEPT = 20_000;

const checksPath = () => join(dataDir(), "freshness.json");
const listsPath = () => join(dataDir(), "freshness-lists.json");

type Get = (url: string, ms: number) => Promise<Response>;
let get: Get = (url, ms) => fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(ms) });

/** For tests: answer requests without the network. */
export function setFetchForTests(f: Get | null) {
  get = f ?? ((url, ms) => fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(ms) }));
  lists = null;
}

async function pool<T, R>(items: T[], n: number, job: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await job(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/** The oldest of these certificates that names exactly this name. */
function oldest(rows: { names: string[]; from: string }[], name: string): Seen {
  let first = Infinity;
  for (const r of rows) {
    if (!r.names.includes(name)) continue;
    const t = Date.parse(r.from);
    if (Number.isFinite(t) && t < first) first = t;
  }
  return Number.isFinite(first) ? first : "none";
}

async function fromCrtSh(name: string): Promise<Seen> {
  try {
    const res = await get(
      `https://crt.sh/?q=${encodeURIComponent(name)}&output=json&deduplicate=Y`,
      45_000,
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as { name_value?: string; not_before?: string }[];
    if (!Array.isArray(rows)) return null;
    return oldest(
      rows.map((r) => ({
        names: String(r.name_value ?? "")
          .toLowerCase()
          .split("\n")
          .map((x) => x.trim()),
        from: `${r.not_before ?? ""}Z`,
      })),
      name,
    );
  } catch {
    return null;
  }
}

/**
 * Cert Spotter, when crt.sh doesn't answer (it is often down). Its free API lists only
 * certificates that are still valid, so this is the oldest current one, not the first ever.
 */
async function fromCertSpotter(name: string): Promise<Seen> {
  try {
    const res = await get(
      `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(name)}&expand=dns_names`,
      20_000,
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as { dns_names?: unknown; not_before?: string }[];
    if (!Array.isArray(rows)) return null;
    return oldest(
      rows.map((r) => ({
        names: Array.isArray(r.dns_names) ? r.dns_names.map((x) => String(x).toLowerCase()) : [],
        from: String(r.not_before ?? ""),
      })),
      name,
    );
  } catch {
    return null;
  }
}

/**
 * The oldest certificate in Certificate Transparency that names exactly this name, and whether
 * only current certificates could be seen (crt.sh down, Cert Spotter answering).
 */
export async function certSeen(name: string): Promise<{ seen: Seen; currentOnly: boolean }> {
  const full = await fromCrtSh(name);
  if (full !== null) return { seen: full, currentOnly: false };
  const current = await fromCertSpotter(name);
  return { seen: current, currentOnly: current !== null };
}

export async function firstCert(name: string): Promise<Seen> {
  return (await certSeen(name)).seen;
}

/** The Internet Archive's first capture of the name (of its first page by address order). */
export async function firstArchived(name: string): Promise<Seen> {
  try {
    const res = await get(
      `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(name)}&matchType=host&output=json&fl=timestamp&limit=1`,
      // The Archive's index often takes 20–40 seconds to answer.
      60_000,
    );
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    if (!text) return "none";
    const rows = JSON.parse(text) as string[][];
    const stamp = rows?.[1]?.[0];
    if (!stamp) return "none";
    const m = stamp.match(/^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/);
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  } catch {
    return null;
  }
}

type Idb = { indexed: boolean; hostnames: string[]; vulns: number } | null;

async function internetDb(ip: string): Promise<Idb> {
  if (!isPublicIp(ip)) return { indexed: false, hostnames: [], vulns: 0 };
  try {
    const res = await get(`https://internetdb.shodan.io/${encodeURIComponent(ip)}`, 15_000);
    if (res.status === 404) return { indexed: false, hostnames: [], vulns: 0 };
    if (!res.ok) return null;
    const d = (await res.json()) as { hostnames?: unknown; vulns?: unknown };
    const hostnames = Array.isArray(d.hostnames)
      ? d.hostnames.filter((h): h is string => typeof h === "string").map((h) => h.toLowerCase())
      : [];
    return { indexed: true, hostnames, vulns: Array.isArray(d.vulns) ? d.vulns.length : 0 };
  } catch {
    return null;
  }
}

let lists: { at: number; lists: PublicLists } | null = null;

/** The public bounty program lists, downloaded at most once a day. Null if they can't be had. */
export async function publicLists(now = Date.now()): Promise<PublicLists | null> {
  if (lists && now - lists.at < LISTS_TTL) return lists.lists;
  const saved = await readJson<{ at: number; domains: string; wildcards: string }>(listsPath());
  if (saved.state === "ok" && now - saved.value.at < LISTS_TTL) {
    lists = { at: saved.value.at, lists: readLists(saved.value.domains, saved.value.wildcards) };
    return lists.lists;
  }
  try {
    const [d, w] = await Promise.all(
      ["domains.txt", "wildcards.txt"].map(async (f) => {
        const res = await get(`${LISTS}/${f}`, 60_000);
        if (!res.ok) throw new Error(String(res.status));
        return res.text();
      }),
    );
    await writeJson(listsPath(), { at: now, domains: d, wildcards: w }).catch(() => undefined);
    lists = { at: now, lists: readLists(d, w) };
    return lists.lists;
  } catch {
    // An older copy is better than none.
    if (saved.state === "ok") {
      lists = { at: saved.value.at, lists: readLists(saved.value.domains, saved.value.wildcards) };
      return lists.lists;
    }
    return null;
  }
}

type Kept = { checks: Record<string, FreshCheck> };

async function kept(): Promise<Kept> {
  const r = await readJson<Kept>(checksPath());
  return r.state === "ok" && r.value && typeof r.value.checks === "object"
    ? r.value
    : { checks: {} };
}

/** What earlier checks found for these names, no older than a week. Asks no one. */
export async function keptFreshness(names: string[], now = Date.now()): Promise<FreshCheck[]> {
  const { checks } = await kept();
  return names
    .map((n) => (Object.hasOwn(checks, n) ? checks[n] : undefined))
    .filter((c): c is FreshCheck => Boolean(c) && now - c!.at < FRESH_TTL);
}

/** Look the names up (each with its public addresses) and keep what was found. */
export async function checkFreshness(
  items: { name: string; ips: string[] }[],
  now = Date.now(),
): Promise<FreshReport> {
  const todo = items.slice(0, MAX_FRESH_NAMES).map((i) => ({
    name: i.name.trim().toLowerCase(),
    ips: [...new Set(i.ips.filter(isPublicIp))].slice(0, 8),
  }));
  const ips = [...new Set(todo.flatMap((t) => t.ips))];
  const [list, certs, archived, idb] = await Promise.all([
    publicLists(now),
    pool(todo, AT_ONCE, (t) => certSeen(t.name)),
    pool(todo, AT_ONCE, (t) => firstArchived(t.name)),
    pool(ips, AT_ONCE, internetDb),
  ]);
  const byIp = new Map(ips.map((ip, i) => [ip, idb[i]]));
  const store = await kept();

  const checked = todo.map((t, i): FreshCheck => {
    const answers = t.ips.map((ip) => ({ ip, a: byIp.get(ip) ?? null }));
    let shodan: FreshSignals["shodan"] = null;
    if (t.ips.length && answers.every((x) => x.a)) {
      const own = answers.filter((x) => !sharedAddress(x.ip));
      shodan = {
        name: answers.some((x) => x.a!.hostnames.includes(t.name)),
        address: own.some((x) => x.a!.indexed),
        vulns: own.reduce((s, x) => s + x.a!.vulns, 0),
      };
    }
    // A source that doesn't answer this time keeps what it said last time, if that is recent.
    const before = Object.hasOwn(store.checks, t.name) ? store.checks[t.name] : undefined;
    const was = before && now - before.at < FRESH_TTL ? before.signals : undefined;
    // A full answer from crt.sh beats a current-only one from Cert Spotter, even an older one.
    const cert = certs[i];
    const wasFull = was && was.firstCert !== null && !was.certCurrentOnly;
    const certPick =
      cert && cert.seen !== null && !(cert.currentOnly && wasFull)
        ? { firstCert: cert.seen, current: cert.currentOnly }
        : { firstCert: was?.firstCert ?? null, current: Boolean(was?.certCurrentOnly) };
    return {
      name: t.name,
      at: now,
      signals: {
        firstCert: certPick.firstCert,
        ...(certPick.current && certPick.firstCert !== null ? { certCurrentOnly: true } : {}),
        firstArchived: archived[i] ?? was?.firstArchived ?? null,
        shodan: shodan ?? (t.ips.length ? (was?.shodan ?? null) : null),
        listed: list ? listedIn(t.name, list) : (was?.listed ?? null),
      },
    };
  });

  for (const c of checked) store.checks[c.name] = c;
  const fresh = Object.entries(store.checks)
    .filter(([, c]) => now - c.at < KEEP)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_KEPT);
  await writeJson(checksPath(), { checks: Object.fromEntries(fresh) }).catch(() => undefined);

  return {
    checked,
    unanswered: {
      certificates: certs.filter((c) => c.seen === null).length,
      archive: archived.filter((c) => c === null).length,
      shodan: idb.filter((c) => c === null).length,
      lists: !list,
    },
  };
}

/**
 * Finding the real server behind a CDN. For each name a CDN answers for, Lattice gathers
 * addresses that might be its real server (the scan's own non-CDN addresses, the domain's MX
 * hosts and SPF addresses, and names that often skip the CDN, like origin.<domain>), then asks
 * each one for the name directly: HTTPS with the name in SNI and the Host header. An address
 * whose certificate covers the name, or that serves the same page as the CDN does, is reported.
 *
 * This sends requests to the target's addresses, like a scan: it runs only when the person
 * says they may test these hosts.
 *
 * Addresses are looked up the way the rest of the machine does (the system's resolver). Mail
 * and text records need a DNS server to ask directly; where the network doesn't allow that
 * (some VPNs and firewalls), they are asked of Cloudflare's DNS over HTTPS instead.
 */
import { promises as dns } from "node:dns";
import http from "node:http";
import https from "node:https";
import type { TLSSocket } from "node:tls";
import { cdnByRange } from "@/lib/geo/cdn";
import {
  apexOf,
  certCovers,
  ORIGIN_GUESSES,
  spfAddresses,
  titleOf,
  type OriginHit,
  type OriginReport,
} from "@/lib/geo/origin";
import { headerOf, pacer, type ProgramRules } from "@/lib/scan/program";
import { isPublicIp } from "@/lib/scan/target";

const TIMEOUT_MS = 4000;
const MAX_BODY = 256 * 1024;
const MAX_CHECKS = 600;
const PARALLEL = 16;
/** A search stops starting checks after this long, and says how many it didn't get to. */
const DEADLINE_MS = 75_000;

type Answer = { status: number; title: string; altNames: string | null };

/** How every request of one search is sent: the program's pace and header. */
type Manners = { pace: () => Promise<void>; headers: Record<string, string> };

function mannersOf(program: ProgramRules | undefined): Manners {
  const headers: Record<string, string> = {
    "User-Agent": "Mozilla/5.0 (Lattice origin check)",
    Accept: "*/*",
  };
  const header = headerOf(program);
  if (header) {
    // A program's User-Agent takes the place of Lattice's own.
    if (header.name.toLowerCase() === "user-agent") delete headers["User-Agent"];
    headers[header.name] = header.value;
  }
  return { pace: pacer(program?.rate), headers };
}

/** One request: to `ip`, asking for `name`. Resolves to null when nothing answers. */
async function ask(ip: string, name: string, secure: boolean, m: Manners): Promise<Answer | null> {
  await m.pace();
  return new Promise((resolve) => {
    const lib = secure ? https : http;
    let altNames: string | null = null;
    const req = lib.request(
      {
        host: ip,
        port: secure ? 443 : 80,
        path: "/",
        method: "GET",
        servername: secure ? name : undefined,
        rejectUnauthorized: false,
        headers: { Host: name, ...m.headers },
        timeout: TIMEOUT_MS,
        agent: false,
      },
      (res) => {
        if (secure) {
          const cert = (res.socket as TLSSocket).getPeerCertificate?.();
          altNames = cert?.subjectaltname ?? null;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > MAX_BODY) res.destroy();
        });
        const done = () => resolve({ status: res.statusCode ?? 0, title: titleOf(body), altNames });
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end();
  });
}

/** What the CDN serves for a name: the page to compare an address's answer with. */
async function baseline(name: string, trouble: Trouble, m: Manners): Promise<Answer | null> {
  try {
    const [ip] = await addressesOf(name, trouble);
    if (!ip) return null;
    // The page with a title: HTTPS first, plain HTTP if that has none.
    const secure = await ask(ip, name, true, m);
    if (secure?.title) return secure;
    return (await ask(ip, name, false, m)) ?? secure;
  } catch {
    return null;
  }
}

/** Answers that mean the name has no such record, rather than that no one could be asked. */
const NO_RECORD = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN"]);

type RecordType = "A" | "AAAA" | "MX" | "TXT";
const TYPE_CODE: Record<RecordType, number> = { A: 1, AAAA: 28, MX: 15, TXT: 16 };

// Its own DNS client, with short waits: the system's lookup can take ten seconds or more to
// say a name doesn't exist, and a search asks about many names that don't.
const resolver = new dns.Resolver({ timeout: 2500, tries: 1 });

/** Records over Cloudflare's DNS over HTTPS, when no DNS server can be asked directly. */
async function overHttps(name: string, type: RecordType): Promise<string[]> {
  const res = await fetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
    { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) },
  );
  if (!res.ok) throw new Error(`DNS over HTTPS answered ${res.status}`);
  const body = (await res.json()) as { Answer?: { type: number; data: string }[] };
  return (body.Answer ?? [])
    .filter((a) => a.type === TYPE_CODE[type])
    .map((a) =>
      type === "MX"
        ? (a.data.split(/\s+/)[1]?.replace(/\.$/, "") ?? "")
        : type === "TXT"
          ? [...a.data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("") || a.data
          : a.data,
    )
    .filter(Boolean);
}

async function direct(name: string, type: RecordType): Promise<string[]> {
  if (type === "A") return resolver.resolve4(name);
  if (type === "AAAA") return resolver.resolve6(name);
  if (type === "MX") {
    const mx = await resolver.resolveMx(name);
    return mx.sort((a, b) => a.priority - b.priority).map((m) => m.exchange);
  }
  return (await resolver.resolveTxt(name)).map((r) => r.join(""));
}

/**
 * A name's records: from the system's DNS servers, or over HTTPS when they can't be reached.
 * `trouble` is set when neither could be asked.
 */
async function records(name: string, type: RecordType, trouble: Trouble): Promise<string[]> {
  if (!trouble.directDown) {
    try {
      return await direct(name, type);
    } catch (e) {
      if (NO_RECORD.has((e as { code?: string }).code ?? "")) return [];
      // No server answered: ask the rest over HTTPS straight away.
      trouble.directDown = true;
    }
  }
  try {
    return await overHttps(name, type);
  } catch {
    trouble.dns = true;
    return [];
  }
}

type Trouble = { dns: boolean; directDown: boolean };

/** A name's addresses, both kinds; none when it has none. */
async function addressesOf(name: string, trouble: Trouble): Promise<string[]> {
  const [a, b] = await Promise.all([records(name, "A", trouble), records(name, "AAAA", trouble)]);
  return [...a, ...b];
}

/** Addresses from the domain's own records and from names that often skip the CDN. */
async function fromDns(apex: string, trouble: Trouble): Promise<{ ip: string; via: string }[]> {
  const out: { ip: string; via: string }[] = [];
  for (const host of (await records(apex, "MX", trouble)).slice(0, 5)) {
    for (const ip of await addressesOf(host, trouble)) out.push({ ip, via: `MX ${host}` });
  }
  for (const rec of await records(apex, "TXT", trouble)) {
    for (const ip of spfAddresses(rec)) out.push({ ip, via: "SPF" });
  }
  await Promise.all(
    ORIGIN_GUESSES.map(async (sub) => {
      const name = `${sub}.${apex}`;
      for (const ip of await addressesOf(name, trouble)) out.push({ ip, via: name });
    }),
  );
  return out;
}

async function inTurn<T>(items: T[], each: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      while (next < items.length) await each(items[next++]);
    }),
  );
}

export async function findOrigins(
  names: string[],
  scanned: string[],
  program?: ProgramRules,
): Promise<OriginReport> {
  const stopAt = Date.now() + DEADLINE_MS;
  const m = mannersOf(program);
  // Every address that might be a real server, with where it came from. One found in a
  // domain's own records is only tried for names in that domain.
  const via = new Map<string, { via: string; apex: string | null }>();
  for (const ip of scanned) via.set(ip.toLowerCase(), { via: "the scan", apex: null });
  const apexes = [...new Set(names.map(apexOf))].slice(0, 10);
  const trouble: Trouble = { dns: false, directDown: false };
  const found = await Promise.all(apexes.map((apex) => fromDns(apex, trouble)));
  apexes.forEach((apex, i) => {
    for (const c of found[i]) {
      const ip = c.ip.toLowerCase();
      if (!via.has(ip)) via.set(ip, { via: c.via, apex });
    }
  });
  const candidates = [...via.keys()].filter((ip) => isPublicIp(ip) && !cdnByRange(ip));

  // Taken a candidate at a time across all names, so a cap still tries every name.
  const pairs: { name: string; ip: string }[] = [];
  for (const ip of candidates) {
    const from = via.get(ip)!;
    for (const name of names)
      if (!from.apex || from.apex === apexOf(name)) pairs.push({ name, ip });
  }
  const tried = pairs.slice(0, MAX_CHECKS);

  const base = new Map<string, Answer | null>();
  await inTurn(names, async (name) => {
    base.set(name, await baseline(name, trouble, m));
  });

  const hits: OriginHit[] = [];
  let checked = 0;
  await inTurn(tried, async ({ name, ip }) => {
    if (Date.now() > stopAt) return;
    checked += 1;
    const want = base.get(name)?.title;
    const same = (a: Answer | null) => !!want && a?.title === want && a.status < 400;
    const secure = await ask(ip, name, true, m);
    // Plain HTTP too, when HTTPS didn't answer or didn't serve the same page.
    const plain = same(secure) ? null : await ask(ip, name, false, m);
    const evidence: string[] = [];
    let score = 0;
    if (secure?.altNames && certCovers(secure.altNames, name)) {
      evidence.push(`its certificate is for ${name}`);
      score += 2;
    }
    if (same(secure) || same(plain)) {
      evidence.push(`it serves the same page ("${want!.slice(0, 80)}")`);
      score += 2;
    }
    if (score > 0) hits.push({ name, ip, via: via.get(ip)?.via ?? "the scan", evidence, score });
  });
  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const notes: string[] = [];
  if (trouble.dns) {
    notes.push(
      "The domain's mail and text records couldn't be read: no DNS server answered, and neither did DNS over HTTPS.",
    );
  }
  if (!candidates.length) {
    notes.push(
      "There was no address to try: every address in the scan for these domains is a CDN's, and their DNS records named no other server.",
    );
  }
  if (candidates.length && !hits.length) {
    notes.push(
      `${candidates.length === 1 ? "The one address tried didn't serve these names" : `None of the ${candidates.length} addresses tried served these names`}: the real server is on an address this scan and the domain's DNS records don't show, or it answers only to the CDN.`,
    );
  }
  if (pairs.length > tried.length) {
    notes.push(
      `${pairs.length - tried.length} checks were left out: at most ${MAX_CHECKS} at a time.`,
    );
  }
  if (checked < tried.length) {
    notes.push(
      `${tried.length - checked} checks were left out: a search stops after ${DEADLINE_MS / 1000} seconds.`,
    );
  }
  return {
    hits,
    notes,
    names: names.length,
    candidates: candidates.length,
    checks: checked,
  };
}

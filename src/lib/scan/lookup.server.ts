/**
 * DNS lookups and polite requests for Lattice's own checks (the origin search, the takeover
 * check). Records come from the system's DNS servers; where the network doesn't allow asking
 * them directly (some VPNs and firewalls), from Cloudflare's DNS over HTTPS instead. Every
 * request keeps to the program's pace and sends its header (program.ts).
 */
import { promises as dns } from "node:dns";
import { headerOf, pacer, type ProgramRules } from "@/lib/scan/program";

/** How every request of one check is sent: the program's pace and header. */
export type Manners = { pace: () => Promise<void>; headers: Record<string, string> };

export function mannersOf(program: ProgramRules | undefined, agent: string): Manners {
  const headers: Record<string, string> = { "User-Agent": agent, Accept: "*/*" };
  const header = headerOf(program);
  if (header) {
    // A program's User-Agent takes the place of Lattice's own.
    if (header.name.toLowerCase() === "user-agent") delete headers["User-Agent"];
    headers[header.name] = header.value;
  }
  return { pace: pacer(program?.rate), headers };
}

/** Answers that mean the name has no such record, rather than that no one could be asked. */
const NO_RECORD = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN"]);
/** The name itself doesn't exist (NXDOMAIN), not just this kind of record. */
const NO_NAME = new Set(["ENOTFOUND", "NXDOMAIN"]);

export type RecordType = "A" | "AAAA" | "MX" | "TXT" | "CNAME";
const TYPE_CODE: Record<RecordType, number> = { A: 1, AAAA: 28, MX: 15, TXT: 16, CNAME: 5 };

/** What went wrong while asking, shared by every lookup of one check. */
export type Trouble = {
  /** Neither the DNS servers nor DNS over HTTPS could be asked. */
  dns: boolean;
  /** The DNS servers can't be asked directly; DNS over HTTPS is used instead. */
  directDown: boolean;
  /** Names that were asked about and don't exist. */
  missing: Set<string>;
};

export const newTrouble = (): Trouble => ({ dns: false, directDown: false, missing: new Set() });

// Its own DNS client, with short waits: the system's lookup can take ten seconds or more to
// say a name doesn't exist, and a check asks about many names that don't.
const resolver = new dns.Resolver({ timeout: 2500, tries: 1 });

async function overHttps(name: string, type: RecordType, trouble: Trouble): Promise<string[]> {
  const res = await fetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
    { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) },
  );
  if (!res.ok) throw new Error(`DNS over HTTPS answered ${res.status}`);
  const body = (await res.json()) as {
    Status?: number;
    Answer?: { type: number; data: string }[];
  };
  if (body.Status === 3) trouble.missing.add(name);
  return (body.Answer ?? [])
    .filter((a) => a.type === TYPE_CODE[type])
    .map((a) =>
      type === "MX"
        ? (a.data.split(/\s+/)[1]?.replace(/\.$/, "") ?? "")
        : type === "TXT"
          ? [...a.data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("") || a.data
          : type === "CNAME"
            ? a.data.replace(/\.$/, "")
            : a.data,
    )
    .filter(Boolean);
}

async function direct(name: string, type: RecordType): Promise<string[]> {
  if (type === "A") return resolver.resolve4(name);
  if (type === "AAAA") return resolver.resolve6(name);
  if (type === "CNAME") return resolver.resolveCname(name);
  if (type === "MX") {
    const mx = await resolver.resolveMx(name);
    return mx.sort((a, b) => a.priority - b.priority).map((m) => m.exchange);
  }
  return (await resolver.resolveTxt(name)).map((r) => r.join(""));
}

/**
 * A name's records: from the system's DNS servers, or over HTTPS when they can't be reached.
 * `trouble` says when neither could be asked, and which names don't exist.
 */
export async function records(name: string, type: RecordType, trouble: Trouble): Promise<string[]> {
  if (!trouble.directDown) {
    try {
      return await direct(name, type);
    } catch (e) {
      const code = (e as { code?: string }).code ?? "";
      if (NO_NAME.has(code)) trouble.missing.add(name);
      if (NO_RECORD.has(code)) return [];
      // No server answered: ask the rest over HTTPS straight away.
      trouble.directDown = true;
    }
  }
  try {
    return await overHttps(name, type, trouble);
  } catch {
    trouble.dns = true;
    return [];
  }
}

/** A name's addresses, both kinds; none when it has none. */
export async function addressesOf(name: string, trouble: Trouble): Promise<string[]> {
  const [a, b] = await Promise.all([records(name, "A", trouble), records(name, "AAAA", trouble)]);
  return [...a, ...b];
}

/** Run `each` over `items`, `parallel` at a time. */
export async function inTurn<T>(
  items: T[],
  parallel: number,
  each: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, items.length) }, async () => {
      while (next < items.length) await each(items[next++]);
    }),
  );
}

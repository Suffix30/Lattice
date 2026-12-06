/**
 * Duplicate risk: how likely other hunters have already been over a name, from what the public
 * record says about it. A name nobody has had a certificate for, that the Internet Archive and
 * Shodan have never seen, and that no public bounty program lists is fresh: a finding there is
 * less likely to be a duplicate. A name in all of them has had many eyes on it.
 *
 * This file scores what the lookups found (freshness.server.ts does the lookups, only when
 * asked). The score is a hint for where to look first, not a measure of anything certain.
 */
import { cdnByRange } from "@/lib/geo/cdn";
import type { GraphData } from "@/lib/graph/types";
import { isPublicIp } from "@/lib/scan/target";

/** What one source said: a date (ms) or "none" when it answered and has nothing, null when it didn't answer. */
export type Seen = number | "none" | null;

export type FreshSignals = {
  /** The oldest certificate in Certificate Transparency (crt.sh) that names it. */
  firstCert: Seen;
  /**
   * Set when crt.sh didn't answer and Cert Spotter did: it lists only certificates still
   * valid, so `firstCert` is the oldest current one, and the name may be much older.
   */
  certCurrentOnly?: boolean;
  /** The first capture the Internet Archive has of it. */
  firstArchived: Seen;
  /** Shodan (InternetDB): the name among an address's names, an address indexed, CVEs listed. */
  shodan: { name: boolean; address: boolean; vulns: number } | null;
  /** The public bounty programs list (bounty-targets-data): by name, by a wildcard, or not at all. */
  listed: "name" | "wildcard" | "none" | null;
};

export type FreshCheck = { name: string; at: number; signals: FreshSignals };

export type FreshReport = {
  checked: FreshCheck[];
  /** How many lookups each source didn't answer. */
  unanswered: { certificates: number; archive: number; shodan: number; lists: boolean };
};

export type FreshLevel = "low" | "medium" | "high";

export type FreshScore = {
  /** 0 (fresh) to 100 (picked over). */
  risk: number;
  level: FreshLevel;
  reasons: string[];
  /** A source didn't answer, so the score leaves it out. */
  partial: boolean;
};

export type FreshName = { name: string; nodeId: string; ips: string[] };

/** Names sent out in one press. Each costs a request to each source, and crt.sh is slow. */
export const MAX_FRESH_NAMES = 50;
/** How long a lookup stays good. */
export const FRESH_TTL = 7 * 24 * 3600_000;

const DAY = 24 * 3600_000;

const ago = (ms: number) => {
  const days = Math.max(0, Math.round(ms / DAY));
  if (days === 0) return "today";
  if (days < 60) return `${days} ${days === 1 ? "day" : "days"} ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
};

/** Names that mean nothing outside their own network: never sent out. */
const LOCAL_NAME =
  /\.(local|localdomain|lan|home|internal|intranet|corp|home\.arpa|test|invalid|localhost)$/;

/** The names in a map worth looking up: public ones, with their public addresses. */
export function freshNames(graph: GraphData): FreshName[] {
  const out: FreshName[] = [];
  for (const n of graph.nodes) {
    if (!n.id.startsWith("dns:")) continue;
    const name = n.id.slice(4).toLowerCase();
    if (!name.includes(".") || LOCAL_NAME.test(name)) continue;
    // A DNS record rather than a host (_dmarc, _domainkey), or BBOT's _wildcard placeholder.
    if (name.split(".").some((label) => label.startsWith("_"))) continue;
    // BBOT's "affiliate": a name the target uses but doesn't own (its DNS or mail provider's).
    const tags = n.tags ?? [];
    if (tags.includes("affiliate") && !tags.includes("in-scope") && !tags.includes("target")) {
      continue;
    }
    const addrs = (n.facts.find((f) => f.k === "Addresses")?.v ?? "")
      .split(/,\s*/)
      .map((a) => a.trim())
      .filter(Boolean);
    const ips = addrs.filter(isPublicIp);
    // A name that only ever led to private addresses is an internal one.
    if (addrs.length && !ips.length) continue;
    out.push({ name, nodeId: n.id, ips: [...new Set(ips)] });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether an address is a CDN's, where Shodan's record says nothing about the name. */
export const sharedAddress = (ip: string) => Boolean(cdnByRange(ip));

/**
 * A wildcard from the public lists as a test: `*.example.com` covers any name under it,
 * `*-prod.example.com` any name ending so. Null for one that isn't a name pattern.
 */
export function wildcardTest(pattern: string): ((name: string) => boolean) | null {
  const p = pattern.trim().toLowerCase();
  if (!p.includes("*") || !/^[a-z0-9*._-]+$/.test(p)) return null;
  const tail = p.slice(p.lastIndexOf("*") + 1);
  // Too loose to say anything: "*" or "*.com".
  if (tail.replace(/^[.-]/, "").split(".").filter(Boolean).length < 2) return null;
  const re = new RegExp(
    `^${p
      .split("*")
      .map((s) => s.replace(/[.]/g, "\\."))
      .join("[a-z0-9._-]*")}$`,
  );
  return (name) => re.test(name) || (p.startsWith("*.") && name === p.slice(2));
}

export type PublicLists = { names: Set<string>; wildcards: ((name: string) => boolean)[] };

export function readLists(domains: string, wildcards: string): PublicLists {
  const names = new Set<string>();
  for (const line of domains.split("\n")) {
    const n = line.trim().toLowerCase().replace(/\.$/, "");
    if (n && !n.includes("*") && /^[a-z0-9._-]+$/.test(n)) names.add(n);
  }
  const tests = wildcards
    .split("\n")
    .map(wildcardTest)
    .filter((t): t is (name: string) => boolean => Boolean(t));
  return { names, wildcards: tests };
}

export function listedIn(name: string, lists: PublicLists): "name" | "wildcard" | "none" {
  if (lists.names.has(name)) return "name";
  return lists.wildcards.some((t) => t(name)) ? "wildcard" : "none";
}

/** The score, and why, from what the sources said. */
export function freshScore(s: FreshSignals, now: number): FreshScore {
  let risk = 0;
  const reasons: string[] = [];
  let partial = false;

  if (s.listed === null) partial = true;
  else if (s.listed === "name") {
    risk += 30;
    reasons.push("Named in a public bounty program's scope");
  } else if (s.listed === "wildcard") {
    risk += 15;
    reasons.push("Under a public bounty program's wildcard");
  } else reasons.push("In no public bounty program's list");

  if (s.firstCert === null) partial = true;
  else if (s.certCurrentOnly) {
    // Only current certificates were seen: the age is a floor, so the score is too.
    partial = true;
    if (s.firstCert === "none")
      reasons.push("No current certificate names it (older ones not checked)");
    else {
      const age = now - s.firstCert;
      risk += age < 30 * DAY ? 0 : age < 180 * DAY ? 10 : age < 730 * DAY ? 20 : 25;
      reasons.push(`Oldest current certificate ${ago(age)} (older ones not checked)`);
    }
  } else if (s.firstCert === "none") {
    reasons.push("No certificate names it, so certificate watchers haven't seen it");
  } else {
    const age = now - s.firstCert;
    risk += age < 30 * DAY ? 0 : age < 180 * DAY ? 10 : age < 730 * DAY ? 20 : 25;
    reasons.push(`First certificate ${ago(age)}`);
  }

  if (s.firstArchived === null) partial = true;
  else if (s.firstArchived === "none") reasons.push("Never archived");
  else {
    const age = now - s.firstArchived;
    risk += age < 365 * DAY ? 10 : 20;
    reasons.push(`First archived ${ago(age)}`);
  }

  if (s.shodan === null) partial = true;
  else {
    if (s.shodan.name) {
      risk += 20;
      reasons.push("Shodan knows the name");
    } else if (s.shodan.address) {
      risk += 10;
      reasons.push("Shodan has its address");
    } else reasons.push("Not in Shodan");
    if (s.shodan.vulns) {
      risk += 5;
      reasons.push(`Shodan lists ${s.shodan.vulns} CVE${s.shodan.vulns === 1 ? "" : "s"} for it`);
    }
  }

  risk = Math.min(100, risk);
  const level: FreshLevel = risk < 30 ? "low" : risk < 60 ? "medium" : "high";
  return { risk, level, reasons, partial };
}

export const LEVEL_LABEL: Record<FreshLevel, string> = {
  low: "Fresh",
  medium: "Some eyes",
  high: "Picked over",
};

/** A check's age as a short phrase, for "checked 3 days ago". */
export const checkedAgo = (at: number, now: number) => ago(now - at);

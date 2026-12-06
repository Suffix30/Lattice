/**
 * The scope file: what a scan watch may aim at on the public internet. It is named at launch
 * with `LATTICE_SCOPE=<file>` and edited by hand; nothing in the page can change its path or
 * what it says. Private and loopback targets never need it.
 *
 * One rule per line:
 *   example.com        exactly this name
 *   *.example.com      any name under example.com (not example.com itself)
 *   192.0.2.7          this address
 *   192.0.2.0/24       this range
 *   !dev.example.com   an exclusion: any rule above, with ! in front
 *   # comment          ignored, as is anything after # on a line
 *
 * A file with a line Lattice can't read is not used at all: a mistyped exclusion must never
 * quietly widen what is allowed.
 */
import { toInt, type Target } from "@/lib/scan/target";
import type { Engine } from "@/lib/scan/types";

type Match =
  | { kind: "name"; name: string }
  | { kind: "suffix"; suffix: string }
  | { kind: "range"; first: number; last: number };

export type ScopeRule = Match & { line: number; text: string; exclude: boolean };

export type ScopeFile = { rules: ScopeRule[]; problems: string[] };

export type ScopeVerdict = { ok: true; rule: string } | { ok: false; reason: string };

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const NAME = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function rangeOf(base: string, prefix: number): { first: number; last: number } {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const first = (toInt(base) & mask) >>> 0;
  return { first, last: (first | (~mask >>> 0)) >>> 0 };
}

function parseMatch(text: string): Match | null {
  if (IPV4.test(text)) {
    const n = toInt(text);
    return { kind: "range", first: n, last: n };
  }
  const cidr = text.match(/^([\d.]+)\/(\d{1,2})$/);
  if (cidr && IPV4.test(cidr[1]) && Number(cidr[2]) <= 32) {
    return { kind: "range", ...rangeOf(cidr[1], Number(cidr[2])) };
  }
  if (text.startsWith("*.") && NAME.test(text.slice(2)))
    return { kind: "suffix", suffix: text.slice(2) };
  if (NAME.test(text)) return { kind: "name", name: text };
  return null;
}

export function parseScopeFile(content: string): ScopeFile {
  const rules: ScopeRule[] = [];
  const problems: string[] = [];
  content.split(/\r?\n/).forEach((raw, i) => {
    const text = raw.replace(/#.*$/, "").trim().toLowerCase().replace(/\.$/, "");
    if (!text) return;
    const exclude = text.startsWith("!");
    const body = exclude ? text.slice(1).trim() : text;
    const match = parseMatch(body);
    if (!match) {
      problems.push(
        `Line ${i + 1} of the scope file isn't a name, *.name, address or range: "${raw.trim()}".`,
      );
      return;
    }
    rules.push({ ...match, line: i + 1, text: raw.replace(/#.*$/, "").trim(), exclude });
  });
  return { rules, problems };
}

/** Where rules come from: the scope file named at launch, or the set's rules in the page. */
export type ScopeSource = "file" | "rules";

const SOURCE: Record<ScopeSource, string> = { file: "the scope file", rules: "your scope rules" };

const quoteIn = (source: ScopeSource) => (r: ScopeRule) =>
  `line ${r.line} of ${SOURCE[source]}, "${r.text}"`;

/** Does a rule cover this name? */
function coversName(r: ScopeRule, name: string): boolean {
  if (r.kind === "name") return r.name === name;
  if (r.kind === "suffix") return name.endsWith(`.${r.suffix}`);
  return false;
}

/** Does a rule cover every name under `name` (the names a subdomain scan reaches)? */
function coversBelow(r: ScopeRule, name: string): boolean {
  return r.kind === "suffix" && (name === r.suffix || name.endsWith(`.${r.suffix}`));
}

/** Names under the target that an exclusion takes out, for BBOT's blacklist. */
function excludedBelow(r: ScopeRule, name: string): string | null {
  if (r.kind === "name" && r.name.endsWith(`.${name}`)) return r.name;
  if (r.kind === "suffix" && r.suffix.endsWith(`.${name}`)) return r.suffix;
  return null;
}

/**
 * Is a target wholly inside the scope file? A private or loopback target always is. For a
 * BBOT scan of a name, the names under it must be allowed too, since BBOT looks for them;
 * exclusions under it are returned so they can be passed to BBOT as its blacklist.
 */
export function checkScope(
  target: Target,
  engine: Engine,
  scope: ScopeFile | null,
  /** What is being checked, for the messages: a watch's run, or a scan started by hand. */
  what: "watch" | "scan" = "watch",
  source: ScopeSource = "file",
): ScopeVerdict & { blacklist?: string[] } {
  const quote = quoteIn(source);
  if (target.private) return { ok: true, rule: "private or loopback address" };
  if (!scope) {
    return {
      ok: false,
      reason: `${target.value} is a public target, and Lattice was started without a scope file (LATTICE_SCOPE). A ${what} can only scan public targets listed there.`,
    };
  }
  if (scope.problems.length) {
    return {
      ok: false,
      reason: `${source === "file" ? "The scope file" : "Your scope rules"} can't be used. ${scope.problems[0]}`,
    };
  }
  const includes = scope.rules.filter((r) => !r.exclude);
  const excludes = scope.rules.filter((r) => r.exclude);

  if (target.kind === "host") {
    const name = target.value;
    const hit = excludes.find((r) => coversName(r, name));
    if (hit) return { ok: false, reason: `${name} is excluded by ${quote(hit)}.` };
    const self = includes.find((r) => coversName(r, name));
    if (!self) return { ok: false, reason: `No rule in ${SOURCE[source]} covers ${name}.` };
    if (engine !== "bbot") return { ok: true, rule: quote(self) };
    // BBOT looks for the names under its target, so those must be allowed too.
    const none = excludes.find((r) => r.kind === "suffix" && r.suffix === name);
    if (none) {
      return {
        ok: false,
        reason: `A BBOT ${what} on ${name} scans the names under it, and those are excluded by ${quote(none)}.`,
      };
    }
    const below = includes.find((r) => coversBelow(r, name));
    if (!below) {
      return {
        ok: false,
        reason: `A BBOT ${what} on ${name} also scans the names under it, and ${SOURCE[source]} ${source === "file" ? "allows" : "allow"} only ${quote(self)}. Add "*.${name}" to allow them.`,
      };
    }
    const blacklist = excludes.map((r) => excludedBelow(r, name)).filter((n): n is string => !!n);
    return { ok: true, rule: `${quote(self)} and ${quote(below)}`, blacklist };
  }

  const { first, last } =
    target.kind === "ip"
      ? { first: toInt(target.value), last: toInt(target.value) }
      : rangeOf(target.base, target.prefix);
  const clash = excludes.find((r) => r.kind === "range" && r.first <= last && r.last >= first);
  if (clash) {
    return {
      ok: false,
      reason:
        target.kind === "ip"
          ? `${target.value} is excluded by ${quote(clash)}.`
          : `${target.value} includes addresses excluded by ${quote(clash)}.`,
    };
  }
  const inside = includes.find((r) => r.kind === "range" && r.first <= first && r.last >= last);
  if (!inside) {
    return {
      ok: false,
      reason: `${target.value} is not wholly inside any range in ${SOURCE[source]}.`,
    };
  }
  return { ok: true, rule: quote(inside) };
}

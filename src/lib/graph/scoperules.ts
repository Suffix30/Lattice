/**
 * Scope as rules: paste a program's scope and every host gets one of three states, with the
 * rule that decided it. The rules are written like the scope file (LATTICE_SCOPE):
 *
 *   example.com        exactly this name
 *   *.example.com      any name under example.com (not example.com itself)
 *   192.0.2.7          this address
 *   192.0.2.0/24       this range
 *   !dev.example.com   an exclusion: any rule above, with ! in front
 *   # comment          ignored
 *
 * An exclusion wins over an inclusion, and a host's own mark (In or Out, set by hand) wins
 * over both. A host no rule mentions is "unlisted": not known to be allowed, worth checking
 * before you touch it. Rules are kept per set of names and marks (see sets.ts).
 */
import { dict, hasOwn, own } from "@/lib/dict";
import { DEFAULT_SET, storageKey } from "@/lib/graph/sets";
import type { ScopeMap, ScopeState } from "@/lib/graph/scope";
import { programFromRules, type ProgramRules } from "@/lib/scan/program";
import { parseScopeFile, type ScopeRule } from "@/lib/scan/scopefile";
import { toInt } from "@/lib/scan/target";
import { readText, removeKey, writeText } from "@/lib/storage";

export type ScopeVerdictState = ScopeState | "unlisted";

export type ScopeInfo = {
  state: ScopeVerdictState;
  /** What decided it: a mark set by hand, or a rule (as written). Absent for unlisted. */
  by?: "mark" | "rule";
  rule?: string;
};

export type ScopeRules = {
  rules: ScopeRule[];
  problems: string[];
  /** The program's rate and header, from @rate and @header lines (see program.ts). */
  program?: ProgramRules;
};

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Rules as typed, read. A line that isn't a rule is reported, and the others still count. */
export function readRules(text: string): ScopeRules {
  const { program, problems, rest } = programFromRules(text);
  const parsed = parseScopeFile(rest);
  return {
    rules: parsed.rules,
    problems: [...parsed.problems.map((p) => p.replace(" of the scope file", "")), ...problems],
    program,
  };
}

function matches(rule: ScopeRule, value: string): boolean {
  if (rule.kind === "range") return IPV4.test(value) && inRange(rule, toInt(value));
  if (rule.kind === "name") return rule.name === value;
  return value.endsWith(`.${rule.suffix}`);
}

function inRange(rule: { first: number; last: number }, n: number): boolean {
  return n >= rule.first && n <= rule.last;
}

/**
 * A host's state from the rules alone. It is checked by its own address and by the names or
 * addresses linked to it, so an excluded address also takes out the name that points at it.
 */
export function ruleVerdict(values: string[], rules: ScopeRule[]): ScopeInfo {
  const all = values.map((v) => v.trim().toLowerCase().replace(/\.$/, "")).filter(Boolean);
  const out = rules.find((r) => r.exclude && all.some((v) => matches(r, v)));
  if (out) return { state: "out", by: "rule", rule: out.text };
  const inc = rules.find((r) => !r.exclude && all.some((v) => matches(r, v)));
  if (inc) return { state: "in", by: "rule", rule: inc.text };
  return { state: "unlisted" };
}

/**
 * Every host's scope: its own mark if it has one, else what the rules say. Returns the map
 * the rest of Lattice reads (in or out; unlisted hosts are left out of it) and each host's
 * reason. With no rules, only marks count and nothing is unlisted.
 */
export function effectiveScope(
  hosts: Array<{ address: string; names: string[] }>,
  marks: ScopeMap,
  rules: ScopeRule[],
): { scope: ScopeMap; info: Record<string, ScopeInfo> } {
  // Addresses come from scans: tables with no prototype, so `constructor` is just a name.
  const scope: ScopeMap = dict();
  const info = dict<ScopeInfo>();
  const decide = (address: string, names: string[]) => {
    const mark = own(marks, address);
    const verdict: ScopeInfo = mark
      ? { state: mark, by: "mark" }
      : rules.length
        ? ruleVerdict([address, ...names], rules)
        : { state: "unlisted" };
    info[address] = verdict;
    if (verdict.state !== "unlisted") scope[address] = verdict.state;
  };
  for (const h of hosts) decide(h.address, h.names);
  // A mark on something not loaded right now still counts when it comes back.
  for (const [address, state] of Object.entries(marks)) {
    if (!hasOwn(info, address)) {
      info[address] = { state, by: "mark" };
      scope[address] = state;
    }
  }
  return { scope, info };
}

/** A host's own mark, if it has one: what its In and Out buttons show. */
export function markOf(info: ScopeInfo | undefined): ScopeState | null {
  return info?.by === "mark" && info.state !== "unlisted" ? info.state : null;
}

/** How many hosts are in, out and unlisted. */
export function scopeCounts(info: Record<string, ScopeInfo>, addresses: string[]) {
  const counts = { in: 0, out: 0, unlisted: 0 };
  for (const a of addresses) counts[own(info, a)?.state ?? "unlisted"] += 1;
  return counts;
}

/** The rules are kept as typed (plain text, not JSON), up to this many characters. */
const RULES_MAX = 20_000;

export function loadRules(set = DEFAULT_SET): string {
  return readText(storageKey("rules", set), "").slice(0, RULES_MAX);
}

/** With storage off, the rules just won't persist. */
export function saveRules(text: string, set = DEFAULT_SET): void {
  if (text.trim()) writeText(storageKey("rules", set), text.slice(0, RULES_MAX));
  else removeKey(storageKey("rules", set));
}

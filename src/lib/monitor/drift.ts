import { parseTarget } from "@/lib/scan/target";

/** What each hostname a watch scans resolved to when the watch was accepted. */
export type Resolved = { at: number; names: Record<string, string[]> };

/** The hostnames among a watch's targets (addresses and ranges cannot drift). */
export function hostNames(targets: string[]): string[] {
  const out: string[] = [];
  for (const t of targets) {
    const parsed = parseTarget(t);
    if (parsed.ok && parsed.target.kind === "host") out.push(parsed.target.value.toLowerCase());
  }
  return [...new Set(out)].sort();
}

/**
 * Why a run should not go ahead because a name now points somewhere it did not when the
 * watch was accepted, or null when every name resolves only to addresses it had then.
 * A name that gains an address it never had counts: that address was never in anyone's view.
 */
export function driftReason(name: string, then: string[], now: string[]): string | null {
  if (!now.length) return `${name} no longer resolves to any address.`;
  const known = new Set(then);
  const fresh = now.filter((a) => !known.has(a));
  if (!fresh.length) return null;
  return (
    `${name} now resolves to ${fresh.join(", ")}, which it did not when the watch was ` +
    `accepted (${then.join(", ") || "no address"}).`
  );
}

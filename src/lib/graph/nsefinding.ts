/**
 * Whether an nmap script result is a finding, and how serious. One rule for the map, the
 * report and the background monitor.
 *
 * A script is a finding when it says something is vulnerable ("State: VULNERABLE",
 * "LIKELY VULNERABLE"), or, for vulners, when it lists CVEs. "NOT VULNERABLE", an error, or a
 * vuln script that printed "false" or nothing is a result, not a finding.
 */

export type NseFinding = {
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  role: string;
};

const RISK = /Risk factor:\s*(critical|high|medium|low)\b/i;

export function nseFinding(id: string, output: string): NseFinding | null {
  const out = output.trim();
  if (!out || /^\s*ERROR\b/i.test(out)) return null;

  if (/vulners/i.test(id)) {
    let top = -1;
    for (const m of out.matchAll(/\bCVE-\d{4}-\d{4,}\s+(\d{1,2}(?:\.\d)?)\b/gi)) {
      top = Math.max(top, Number(m[1]));
    }
    if (top < 0)
      return /\bCVE-\d{4}-\d{4,}\b/i.test(out) ? { severity: "MEDIUM", role: "Known CVEs" } : null;
    return { severity: fromScore(top), role: `Known CVEs, highest score ${top}` };
  }

  // nmap prints the state in capitals; "NOT VULNERABLE" is taken out before looking.
  const said = out.replace(/\bNOT VULNERABLE\b/gi, "");
  if (!/\bVULNERABLE\b/.test(said)) return null;
  const likely = /\bLIKELY VULNERABLE\b/.test(said) && !/State:\s*VULNERABLE\b/.test(said);
  const risk = said.match(RISK)?.[1]?.toUpperCase() as NseFinding["severity"] | undefined;
  return {
    severity: risk ?? (likely ? "MEDIUM" : "HIGH"),
    role: likely ? "Reported likely vulnerable" : "Reported vulnerable",
  };
}

function fromScore(score: number): NseFinding["severity"] {
  if (score >= 9) return "CRITICAL";
  if (score >= 7) return "HIGH";
  if (score >= 4) return "MEDIUM";
  return "LOW";
}

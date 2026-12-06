/**
 * "Find the real servers": for the names a CDN answers for in this scan, look for the servers
 * behind it (see origin.server.ts) and put the ones found on the map. It sends requests to
 * the target's addresses, so it asks for the same yes as a scan. Names are checked 25 at a
 * time; a scan with more is finished with "Check the next".
 */
import { describeProgram, type ProgramRules } from "@/lib/scan/program";
import { useState } from "react";
import { Crosshair } from "lucide-react";
import { findOrigins } from "@/lib/geo/api";
import { MAX_FRONTED, type OriginReport, type OriginTargets } from "@/lib/geo/origin";

/** Two reports as one: the next batch's added to what was found before. */
function joined(a: OriginReport | null, b: OriginReport): OriginReport {
  if (!a) return b;
  return {
    hits: [...a.hits, ...b.hits],
    notes: [...new Set([...a.notes, ...b.notes])],
    names: a.names + b.names,
    candidates: Math.max(a.candidates, b.candidates),
    checks: a.checks + b.checks,
  };
}

export function OriginFinder({
  targets,
  report,
  onReport,
  onShow,
  program,
}: {
  targets: OriginTargets;
  /** What the searches so far found, kept by the page so it survives closing the panel. */
  report: OriginReport | null;
  onReport: (report: OriginReport) => void;
  /** Fly to a server that was found. */
  onShow: (ip: string) => void;
  /** The program's rate and header: every request of the search keeps to them. */
  program?: ProgramRules;
}) {
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = targets.fronted.length;
  const done = Math.min(report?.names ?? 0, n);
  const batch = targets.fronted.slice(done, done + MAX_FRONTED);

  const run = async (fresh: boolean) => {
    const names = (fresh ? targets.fronted.slice(0, MAX_FRONTED) : batch).map((f) => f.name);
    if (!names.length) return;
    setBusy(true);
    setError(null);
    try {
      const got = await findOrigins({
        data: { names, candidates: targets.candidates, authorized: true, program },
      });
      onReport(joined(fresh ? null : report, got));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The search failed.");
    } finally {
      setBusy(false);
    }
  };

  if (!n) {
    return (
      <p className="mt-3 text-xs text-pretty text-muted">
        No names in this scan&apos;s scope sit behind a CDN, so there is no real server to look for.
      </p>
    );
  }
  const shown = targets.fronted.slice(0, 8).map((f) => f.name);
  return (
    <section className="mt-4 grid gap-2" aria-label="Find the real servers">
      <h3 className="text-xs tracking-widest text-muted uppercase">Real servers</h3>
      <p className="text-xs text-pretty text-muted">
        {n} {n === 1 ? "name" : "names"} in this scan {n === 1 ? "is" : "are"} behind a CDN:{" "}
        <span className="text-fg">
          {shown.join(", ")}
          {n > shown.length ? ` and ${n - shown.length} more` : ""}
        </span>
        . Lattice tries the scan&apos;s other addresses in the same domains, the domain&apos;s mail
        and SPF records and names like origin.&lt;domain&gt;, asking each one for the site directly.{" "}
        {n > MAX_FRONTED ? `It checks ${MAX_FRONTED} names at a time.` : ""}
      </p>
      <label className="flex items-start gap-2 text-xs text-fg">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={allowed}
          onChange={(e) => setAllowed(e.target.checked)}
        />
        <span>I have permission to test these hosts.</span>
      </label>
      {(targets.leftOut || describeProgram(program)) && (
        <p className="text-xs text-pretty text-muted">
          {targets.leftOut
            ? `${targets.leftOut} ${targets.leftOut === 1 ? "name or address your scope rules exclude is" : "names and addresses your scope rules exclude are"} left alone. `
            : ""}
          {describeProgram(program)
            ? `Every request keeps to the program: ${describeProgram(program)}.`
            : ""}
        </p>
      )}
      <button
        type="button"
        disabled={!allowed || busy}
        onClick={() => void run(true)}
        className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-line text-sm text-fg hover:bg-surface-2 disabled:opacity-50"
      >
        <Crosshair className="size-4" />
        {busy ? "Looking… (up to a minute)" : report ? "Look again" : "Find the real servers"}
      </button>
      {error && (
        <p className="text-xs text-pretty text-muted" role="alert">
          {error}
        </p>
      )}
      {report && (
        <div className="grid gap-1.5">
          <p className="text-xs text-muted tabular-nums">
            {report.hits.length ? `Found ${report.hits.length}` : "Nothing found"} · {done} of {n}{" "}
            names checked · {report.candidates} {report.candidates === 1 ? "address" : "addresses"}{" "}
            tried in {report.checks} checks
          </p>
          {report.notes.map((note) => (
            <p key={note} className="text-xs text-pretty text-muted">
              {note}
            </p>
          ))}
          {batch.length > 0 && (
            <button
              type="button"
              disabled={!allowed || busy}
              onClick={() => void run(false)}
              className="h-9 rounded-full border border-line text-xs text-fg hover:bg-surface-2 disabled:opacity-50"
            >
              Check the next {batch.length} {batch.length === 1 ? "name" : "names"}
            </button>
          )}
          <ul className="grid gap-1">
            {report.hits.map((h) => (
              <li key={`${h.name} ${h.ip}`}>
                <button
                  type="button"
                  onClick={() => onShow(h.ip)}
                  className="w-full rounded-lg border border-line px-3 py-2 text-left text-xs hover:border-accent"
                >
                  <span className="block text-fg">
                    {h.name} → <span className="tabular-nums">{h.ip}</span>
                    {h.score >= 4 ? " · confirmed" : " · likely"}
                  </span>
                  <span className="block text-pretty text-muted">
                    From {h.via}: {h.evidence.join(", and ")}.
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * Subdomain takeover, on the Nodes panel: names in this map that point at a hosting service
 * where a deleted site leaves the name for anyone to take (takeover.ts), and a check of them
 * on request (takeover.server.ts). The check asks DNS and sends a request or two to each
 * name, so it asks for the same yes as a scan, and leaves out names the scope rules exclude.
 */
import { ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";
import { useState } from "react";
import {
  MAX_TAKEOVER_NAMES,
  takeoverState,
  type TakeoverCheck,
  type TakeoverLead,
} from "@/lib/graph/takeover";
import { checkTakeovers } from "@/lib/scan/api";
import { describeProgram, type ProgramRules } from "@/lib/scan/program";

const EDGE_NOTE =
  "This service only sometimes lets a left-behind name be taken (it may check who owns the domain), so try it by hand before reporting.";

export function TakeoverList({
  leads,
  checks,
  onChecks,
  excluded,
  program,
  onSelect,
}: {
  leads: TakeoverLead[];
  checks: Record<string, TakeoverCheck>;
  onChecks: (checks: TakeoverCheck[]) => void;
  /** Whether the scope rules exclude a name: excluded names are never checked. */
  excluded: (name: string) => boolean;
  program?: ProgramRules;
  onSelect: (nodeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (!leads.length) return null;

  const states = leads.map((lead) => ({ lead, state: takeoverState(lead, checks[lead.name])! }));
  const hot = states.filter((s) => s.state.hot).length;
  const allowedNames = leads.map((l) => l.name).filter((n) => !excluded(n));
  const leftOut = leads.length - allowedNames.length;
  const batch = allowedNames.slice(0, MAX_TAKEOVER_NAMES);
  const rules = describeProgram(program);

  const run = async () => {
    setBusy(true);
    setNote(null);
    try {
      const report = await checkTakeovers({ data: { names: batch, authorized: true, program } });
      onChecks(report.checked);
      const likely = report.checked.filter((c) => c.verdict === "likely").length;
      const parts = [
        `Checked ${report.checked.length}: ${likely ? `${likely} likely open` : "none likely open"}.`,
      ];
      if (report.notReached) parts.push(`${report.notReached} weren't reached in time.`);
      if (report.dnsTrouble) parts.push("DNS couldn't be asked, so some answers say nothing.");
      setNote(parts.join(" "));
    } catch (e) {
      setNote(e instanceof Error ? e.message : "The check failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-4 grid gap-1.5 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex items-center justify-between gap-2 text-left text-muted hover:text-fg"
      >
        <span className="flex items-center gap-1">
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          Takeover ({leads.length})
        </span>
        <span className={hot ? "text-[#ff5a6a] tabular-nums" : "tabular-nums"}>
          {hot ? `${hot} likely open` : "none likely open"}
        </span>
      </button>
      {open && (
        <>
          <p className="text-pretty text-muted">
            Names that point (CNAME) at a hosting service where a deleted site leaves the name for
            anyone to take. Likely open: the name it points at is gone, or the service shows its
            page for a site nobody has. Lattice only looks; it never takes anything.
          </p>
          <ul className="grid gap-1">
            {states.map(({ lead, state }) => (
              <li key={lead.name}>
                <button
                  type="button"
                  onClick={() => onSelect(lead.nodeId)}
                  className="w-full rounded-lg border border-line px-2.5 py-1.5 text-left hover:border-accent"
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-fg">{lead.name}</span>
                    <span className={state.hot ? "shrink-0 text-[#ff5a6a]" : "shrink-0 text-muted"}>
                      {state.label}
                    </span>
                  </span>
                  <span className="block text-pretty text-muted">
                    {state.service ? `${state.service}: ` : ""}
                    {state.text}
                    {state.edge && state.hot ? ` ${EDGE_NOTE}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <label className="mt-1 flex items-start gap-2 text-fg">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={allowed}
              onChange={(e) => setAllowed(e.target.checked)}
            />
            <span>I have permission to test these hosts.</span>
          </label>
          {(leftOut > 0 || rules || allowedNames.length > batch.length) && (
            <p className="text-pretty text-muted">
              {leftOut
                ? `${leftOut} ${leftOut === 1 ? "name your scope rules exclude is" : "names your scope rules exclude are"} left alone. `
                : ""}
              {allowedNames.length > batch.length
                ? `The first ${MAX_TAKEOVER_NAMES} are checked. `
                : ""}
              {rules ? `Every request keeps to the program: ${rules}.` : ""}
            </p>
          )}
          <button
            type="button"
            disabled={!allowed || busy || !batch.length}
            onClick={() => void run()}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-full border border-line text-fg hover:bg-surface-2 disabled:opacity-50"
          >
            <ShieldAlert className="size-4" />
            {busy
              ? "Checking… (up to a minute)"
              : `Check ${batch.length} ${batch.length === 1 ? "name" : "names"}`}
          </button>
          {note && (
            <p className="text-pretty text-fg" role="status">
              {note}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The takeover part of a host's details: where it points, what was seen, what to do. */
export function TakeoverPanel({ lead, check }: { lead?: TakeoverLead; check?: TakeoverCheck }) {
  const state = takeoverState(lead, check);
  if (!state) return null;
  const chain = check?.chain.length ? check.chain : lead?.target ? [lead.name, lead.target] : [];
  return (
    <section className="mt-4 grid gap-1.5 text-xs" aria-label="Subdomain takeover">
      <h3 className="text-xs tracking-widest text-muted uppercase">Takeover</h3>
      <p className={state.hot ? "text-[#ff5a6a]" : "text-fg"}>
        {state.label[0].toUpperCase() + state.label.slice(1)}
        {state.service ? ` · ${state.service}` : ""}
        {state.checked ? " · checked" : " · from the scan"}
      </p>
      {chain.length > 1 && <p className="font-mono break-all text-fg">{chain.join(" → ")}</p>}
      <p className="text-pretty text-muted">{state.text}</p>
      {state.edge && <p className="text-pretty text-muted">{EDGE_NOTE}</p>}
      {state.hot && (
        <p className="text-pretty text-muted">
          To confirm, see whether the name it points at can be created on{" "}
          {state.service ?? "the service"} with your own account, following the program&apos;s
          rules. Programs usually want proof without serving content to their users.
        </p>
      )}
    </section>
  );
}

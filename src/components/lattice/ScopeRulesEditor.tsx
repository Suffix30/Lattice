import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

/**
 * The scope rules of the set in use: paste a program's scope and every host is in, out or
 * unlisted, with the rule that decided it. Kept in the browser with the set's names and marks.
 */
export function ScopeRulesEditor({
  text,
  onText,
  problems,
  ruleCount,
  counts,
  setName,
}: {
  text: string;
  onText: (text: string) => void;
  problems: string[];
  ruleCount: number;
  counts: { in: number; out: number; unlisted: number };
  setName: string;
}) {
  const [open, setOpen] = useState(false);
  const summary = ruleCount
    ? `${counts.in} in · ${counts.out} out · ${counts.unlisted} unlisted`
    : "none yet";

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
          Scope rules{ruleCount ? ` (${ruleCount})` : ""}
        </span>
        <span className="tabular-nums">{summary}</span>
      </button>
      {open && (
        <>
          <textarea
            value={text}
            onChange={(e) => onText(e.target.value)}
            rows={6}
            spellCheck={false}
            aria-label={`Scope rules for ${setName}`}
            placeholder={"*.example.com\nexample.com\n192.0.2.0/24\n!dev.example.com"}
            className="w-full resize-y rounded-lg border border-line bg-bg px-2 py-1.5 font-mono text-xs text-fg outline-none placeholder:text-muted focus-visible:border-accent"
          />
          <p className="text-pretty text-muted">
            One per line: a name, <code>*.name</code> for the names under it, an address or a range.
            Start a line with <code>!</code> to take it out. Out wins over in, and a host you mark
            by hand wins over both. Hosts no rule mentions are unlisted. Kept for the set {setName},
            in this browser.
          </p>
          {problems.length > 0 && (
            <ul className="grid gap-0.5 text-fg">
              {problems.slice(0, 5).map((p) => (
                <li key={p}>{p} That line is ignored.</li>
              ))}
              {problems.length > 5 && <li>and {problems.length - 5} more.</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

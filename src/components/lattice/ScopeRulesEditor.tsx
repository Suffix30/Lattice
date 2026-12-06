import { ChevronDown, ChevronRight, FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { importScope, importedBlock } from "@/lib/graph/scopeimport";
import { describeProgram, type ProgramRules } from "@/lib/scan/program";

/** Largest scope file read, in bytes. */
const MAX_FILE = 2 * 1024 * 1024;

/**
 * The scope rules of the set in use: paste a program's scope, or import the file its
 * platform gives you, and every host is in, out or unlisted, with the rule that decided it.
 * The program's rate and header are two more lines here (@rate, @header). Kept in the browser
 * with the set's names and marks; a scan started from Run must stay inside them.
 */
export function ScopeRulesEditor({
  text,
  onText,
  problems,
  ruleCount,
  counts,
  setName,
  program,
}: {
  text: string;
  onText: (text: string) => void;
  problems: string[];
  ruleCount: number;
  counts: { in: number; out: number; unlisted: number };
  setName: string;
  program?: ProgramRules;
}) {
  const [open, setOpen] = useState(false);
  const [imported, setImported] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const summary = ruleCount
    ? `${counts.in} in · ${counts.out} out · ${counts.unlisted} unlisted`
    : "none yet";
  const programLine = describeProgram(program);

  const importFile = async (f: File) => {
    if (f.size > MAX_FILE) {
      setImported(`${f.name} is larger than 2 MB, so it wasn't read.`);
      return;
    }
    const result = importScope(await f.text());
    if (!result.rules.length && !result.skipped.length) {
      setImported(`Nothing in ${f.name} looked like a scope: no names, addresses or ranges.`);
      return;
    }
    const block = importedBlock(result, f.name);
    onText(text.trim() ? `${text.replace(/\s+$/, "")}\n\n${block}\n` : `${block}\n`);
    const { counts: c } = result;
    setImported(
      `Added ${c.in} in and ${c.out} out from ${f.name}${
        c.skipped === 1
          ? "; 1 couldn't be a rule and is listed as a comment"
          : c.skipped
            ? `; ${c.skipped} couldn't be rules and are listed as comments`
            : ""
      }. Look them over: the rules decide what Run may scan.`,
    );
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
          Scope rules{ruleCount ? ` (${ruleCount})` : ""}
        </span>
        <span className="tabular-nums">{summary}</span>
      </button>
      {open && (
        <>
          <textarea
            value={text}
            onChange={(e) => onText(e.target.value)}
            rows={7}
            spellCheck={false}
            aria-label={`Scope rules for ${setName}`}
            placeholder={
              "*.example.com\nexample.com\n192.0.2.0/24\n!dev.example.com\n@rate 5\n@header X-Bug-Bounty: yourname"
            }
            className="w-full resize-y rounded-lg border border-line bg-bg px-2 py-1.5 font-mono text-xs text-fg outline-none placeholder:text-muted focus-visible:border-accent"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => file.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-fg hover:border-accent"
            >
              <FileUp className="size-3.5" /> Import a program's scope…
            </button>
            <input
              ref={file}
              type="file"
              accept=".csv,.json,.txt,text/csv,application/json,text/plain"
              className="hidden"
              aria-label="Program scope file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void importFile(f);
              }}
            />
            {programLine && (
              <span className="text-fg">
                Program: <span className="text-muted">{programLine}</span>
              </span>
            )}
          </div>
          {imported && (
            <p className="text-pretty text-fg" role="status">
              {imported}
            </p>
          )}
          <p className="text-pretty text-muted">
            One per line: a name, <code>*.name</code> for the names under it, an address or a range.
            Start a line with <code>!</code> to take it out. Out wins over in, and a host you mark
            by hand wins over both. Hosts no rule mentions are unlisted. A scan started from Run
            must stay inside these rules. <code>@rate 5</code> keeps scans and Lattice&apos;s own
            checks to 5 requests a second, and <code>@header Name: value</code> sends a header the
            program asks for. Import reads HackerOne&apos;s scope CSV or JSON, Bugcrowd-style
            program lists and plain lists, in this browser. Kept for the set {setName}, in this
            browser.
          </p>
          {problems.length > 0 && (
            <ul className="grid gap-0.5 text-fg">
              {problems.slice(0, 5).map((p) => (
                <li key={p}>
                  {p} That line is ignored, and Run won&apos;t start a scan until it&apos;s fixed.
                </li>
              ))}
              {problems.length > 5 && <li>and {problems.length - 5} more.</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

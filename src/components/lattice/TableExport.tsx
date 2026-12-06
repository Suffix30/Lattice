import { Download } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { dict, own } from "@/lib/dict";
import {
  exportCaption,
  exportFilename,
  findingMarkdown,
  findingRecords,
  findingsCsv,
  serviceRecords,
  servicesCsv,
  toJson,
  type FindingItem,
  type ServiceItem,
} from "@/lib/graph/exports";
import type { HostFinding, HostRow } from "@/lib/graph/hosttable";
import type { ScopeMap } from "@/lib/graph/scope";
import type { ScopeInfo } from "@/lib/graph/scoperules";

/** Hand a file to the browser to save. It is built here from a Blob; nothing is sent. */
function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Props =
  { what: "services"; items: ServiceItem[] } | { what: "findings"; items: FindingItem[] };

/**
 * CSV and JSON of the rows the Services or Findings tab shows now (its filter included).
 * Hosts marked out of scope are left out unless the box is ticked.
 */
export function TableExport({
  scopeInfo,
  hideOut,
  ...props
}: Props & { scopeInfo: Record<string, ScopeInfo>; hideOut: boolean }) {
  const [includeOut, setIncludeOut] = useState(false);
  const [note, setNote] = useState("");
  const scope = useMemo(() => {
    const map: ScopeMap = dict();
    for (const [address, info] of Object.entries(scopeInfo))
      if (info.state === "in" || info.state === "out") map[address] = info.state;
    return map;
  }, [scopeInfo]);

  const build = () => {
    if (props.what === "services") {
      const r = serviceRecords(props.items, scope, includeOut);
      return {
        ...r,
        count: r.records.length,
        json: () => toJson(r.records),
        csv: () => servicesCsv(r.records),
      };
    }
    const r = findingRecords(props.items, scope, includeOut);
    return {
      ...r,
      count: r.records.length,
      json: () => toJson(r.records),
      csv: () => findingsCsv(r.records),
    };
  };

  const save = (ext: "csv" | "json") => {
    const result = build();
    if (!result.count) {
      setNote(
        result.outOfScope
          ? "Everything shown is out of scope. Tick “Include out of scope” to export it."
          : `No ${props.what} to export.`,
      );
      return;
    }
    download(
      exportFilename(props.what, ext),
      result[ext](),
      ext === "json" ? "application/json" : "text/csv;charset=utf-8",
    );
    const count = result.count;
    const noun = props.what === "services" ? "service" : "finding";
    const caption = exportCaption(result.outOfScope, includeOut);
    setNote(`Saved ${count} ${noun}${count === 1 ? "" : "s"}${caption ? ` · ${caption}` : ""}`);
  };

  const outCount = props.items.filter((i) => own(scope, i.host.address) === "out").length;

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <button
        type="button"
        title={`Save the ${props.what} shown as a spreadsheet file`}
        onClick={() => save("csv")}
        className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
      >
        <Download className="size-3.5" /> CSV
      </button>
      <button
        type="button"
        title={`Save the ${props.what} shown as JSON`}
        onClick={() => save("json")}
        className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
      >
        <Download className="size-3.5" /> JSON
      </button>
      {!hideOut && (
        <label className="flex min-h-8 items-center gap-2 text-muted">
          <input
            type="checkbox"
            checked={includeOut}
            onChange={(e) => {
              setIncludeOut(e.target.checked);
              setNote("");
            }}
            className="size-4 shrink-0"
            style={{ accentColor: "var(--color-accent)" }}
          />
          <span>Include out of scope{outCount ? ` (${outCount} rows)` : ""}</span>
        </label>
      )}
      <span role="status" className="text-muted">
        {note}
      </span>
    </div>
  );
}

/** Copy one finding as Markdown for a report. */
export function CopyFindingMarkdown({ host, finding }: { host: HostRow; finding: HostFinding }) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  const timer = useRef<number | undefined>(undefined);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(findingMarkdown(host, finding));
      setState("done");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState(""), 2000);
  };
  return (
    <button
      type="button"
      aria-label={`Copy ${finding.title} as Markdown`}
      onClick={() => void copy()}
      className="rounded-full border border-line px-2.5 py-1 whitespace-nowrap hover:bg-surface-2"
    >
      {state === "done" ? "Copied" : state === "failed" ? "Couldn't copy" : "Copy as Markdown"}
    </button>
  );
}

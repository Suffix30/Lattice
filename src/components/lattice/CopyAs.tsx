import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { COPY_KINDS, copyAs, copyCaption, type CopyKind } from "@/lib/graph/copyas";
import type { ScopeMap } from "@/lib/graph/scope";
import type { GraphData } from "@/lib/graph/types";
import type { GeoHost } from "@/lib/geo/types";

/**
 * Copy the hosts on the map as a list for the next tool. Hosts marked out of scope are left
 * out unless the box is ticked; the caption under the choices says how many were.
 */
export function CopyAs({
  graph,
  geo,
  scope,
}: {
  graph: GraphData;
  geo: GeoHost[];
  scope: ScopeMap;
}) {
  const [open, setOpen] = useState(false);
  const [includeOut, setIncludeOut] = useState(false);
  const [note, setNote] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const outCount = Object.values(scope).filter((s) => s === "out").length;

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  async function copy(kind: CopyKind) {
    const result = copyAs(kind, graph, geo, scope, includeOut);
    if (!result.count) {
      setNote(`Nothing to copy as ${COPY_KINDS.find((k) => k.id === kind)?.label ?? kind}.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(result.text);
      setNote(`Copied ${copyCaption(kind, result, includeOut)}`);
    } catch {
      setNote("The browser would not let Lattice copy. Allow clipboard access and try again.");
    }
  }

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        title="Copy the hosts as a list for another tool"
        aria-label="Copy as"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          setNote("");
        }}
        className={
          "inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-full border text-sm @min-[74rem]:w-auto @min-[74rem]:px-3.5 " +
          "transition-[background-color,border-color,color] duration-150 ease-out " +
          (open
            ? "border-accent bg-accent text-accent-ink"
            : "border-line bg-surface text-fg hover:bg-surface-2")
        }
      >
        <Copy className="size-4" />
        <span className="hidden whitespace-nowrap @min-[74rem]:inline">Copy as</span>
      </button>
      {open && (
        <div className="absolute right-0 top-12 z-30 grid w-64 gap-1 rounded-xl border border-line bg-surface p-2 text-xs shadow-lg">
          {COPY_KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => void copy(k.id)}
              className="grid rounded-lg px-2 py-1.5 text-left hover:bg-surface-2"
            >
              <span className="text-sm text-fg">{k.label}</span>
              <span className="text-muted">{k.hint}</span>
            </button>
          ))}
          <label className="flex min-h-8 items-center gap-2 px-2 text-muted">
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
            <span>
              Include out of scope
              {outCount ? ` (${outCount} marked)` : ""}
            </span>
          </label>
          <p role="status" className="min-h-4 px-2 text-pretty text-fg">
            {note ||
              (includeOut
                ? "Out-of-scope hosts will be copied too."
                : outCount
                  ? "Hosts marked out of scope are left out."
                  : "")}
          </p>
        </div>
      )}
    </div>
  );
}

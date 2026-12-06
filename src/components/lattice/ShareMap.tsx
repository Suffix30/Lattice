import { useEffect, useMemo, useRef, useState } from "react";
import { Send } from "lucide-react";
import type { GeoHost } from "@/lib/geo/types";
import type { Labels } from "@/lib/graph/labels";
import type { Notes } from "@/lib/graph/notes";
import type { ScopeMap } from "@/lib/graph/scope";
import type { GraphData } from "@/lib/graph/types";
import { makeShare, shareFileName, type ShareChoices } from "@/lib/share";

/**
 * Save the map as a file for a teammate, who opens it with Import. Out-of-scope hosts and your
 * own connection are taken out first; the counts say what goes and what was left out.
 */
export function ShareMap(props: {
  title: string;
  graph: GraphData;
  geo: GeoHost[];
  labels: Labels;
  scope: ScopeMap;
  marks: ScopeMap;
  rules: string;
  notes: Notes;
}) {
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<ShareChoices>({ names: true, scope: true, notes: false });
  const [note, setNote] = useState("");
  const box = useRef<HTMLDivElement>(null);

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

  const share = useMemo(
    () => (open ? makeShare({ ...props, choices }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      open,
      choices,
      props.graph,
      props.geo,
      props.labels,
      props.scope,
      props.marks,
      props.rules,
      props.notes,
    ],
  );
  const c = share?.counts;

  const save = () => {
    if (!share) return;
    const blob = new Blob([JSON.stringify(share.bundle)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = shareFileName(props.title);
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNote(`Saved ${a.download}. Your teammate opens it with Import.`);
  };

  const box2 = (key: keyof ShareChoices, label: string) => (
    <label className="flex min-h-8 items-center gap-2 px-2 text-fg">
      <input
        type="checkbox"
        checked={choices[key]}
        onChange={(e) => {
          setChoices((cur) => ({ ...cur, [key]: e.target.checked }));
          setNote("");
        }}
        className="size-4 shrink-0"
        style={{ accentColor: "var(--color-accent)" }}
      />
      <span>{label}</span>
    </label>
  );

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        title="Save the map as a file for a teammate, without out-of-scope hosts or your own connection"
        aria-label="Share"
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
        <Send className="size-4" />
        <span className="hidden whitespace-nowrap @min-[74rem]:inline">Share</span>
      </button>
      {open && c && (
        <div className="absolute right-0 top-12 z-30 grid w-72 gap-1 rounded-xl border border-line bg-surface p-2 text-xs shadow-lg">
          <p className="px-2 pt-1 text-pretty text-muted">
            A file your teammate opens with Import. Out-of-scope hosts and your own connection are
            always taken out.
          </p>
          {box2("names", "Names you gave hosts")}
          {box2("scope", "Scope marks and rules")}
          {box2("notes", "Statuses and notes")}
          <div
            className="grid gap-0.5 rounded-lg bg-bg px-2 py-1.5 tabular-nums"
            aria-label="What is shared"
          >
            <span className="text-fg">
              Goes: {c.hosts} hosts · {c.findings} findings · {c.placed} on the world map
              {choices.names ? ` · ${c.names} names` : ""}
              {choices.scope ? ` · ${c.marks} scope marks` : ""}
              {choices.notes ? ` · ${c.notes} notes` : ""}
            </span>
            <span className="text-muted">
              Left out: {c.outOfScope} out of scope ·{" "}
              {c.self ? "your scan machine" : "no scan machine"} · {c.lookups} placed by hand
            </span>
          </div>
          <button
            type="button"
            onClick={save}
            className="mt-1 h-9 rounded-full border border-accent bg-accent text-sm text-accent-ink"
          >
            Save shared map
          </button>
          <p role="status" className="min-h-4 px-2 text-pretty text-fg">
            {note}
          </p>
        </div>
      )}
    </div>
  );
}

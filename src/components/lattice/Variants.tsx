/**
 * Variant hunting, in a host's details: the hosts in every saved program that are built the
 * same way as this one (variants.ts), so what worked here can be tried there. Reads the runs
 * this browser keeps and the projects on disk; nothing is sent anywhere.
 */
import { Copy, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { historyTitle, readHistories } from "@/lib/backup";
import { hostRows } from "@/lib/graph/hosttable";
import type { GraphData, GraphNode } from "@/lib/graph/types";
import {
  findVariants,
  newestRuns,
  printRun,
  signalKey,
  signalsOf,
  signalText,
  type VariantSearch,
} from "@/lib/graph/variants";
import { snapshotFromGraph, type Snapshot } from "@/lib/monitor/snapshot";
import { allSnapshots } from "@/lib/monitor/store";
import { getProjectRuns } from "@/lib/project/api";

const THIS_MAP = "This map";

/** The host row a host or finding node belongs to. */
function rowFor(graph: GraphData, node: GraphNode) {
  const rows = hostRows(graph);
  return (
    rows.find((r) => r.id === node.id) ??
    (node.kind === "finding" ? rows.find((r) => r.findings.some((f) => f.id === node.id)) : null)
  );
}

export function VariantPanel({
  graph,
  node,
  history,
  onSelect,
}: {
  graph: GraphData;
  node: GraphNode;
  /** The history the map's run is kept in, so it isn't searched twice. */
  history: string;
  onSelect: (id: string) => void;
}) {
  const row = useMemo(() => rowFor(graph, node), [graph, node]);
  const signals = useMemo(
    () => (row ? signalsOf({ services: row.services, marks: row.marks, titles: row.titles }) : []),
    [row],
  );
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<(VariantSearch & { note?: string }) | null>(null);
  const [copied, setCopied] = useState(false);
  if (!row || !signals.length) return null;

  async function search() {
    if (!row) return;
    setBusy(true);
    setCopied(false);
    let note: string | undefined;
    const sources: Array<{ program: string; histories: Record<string, Snapshot[]> }> = [];
    const stored = allSnapshots();
    for (const [key, list] of Object.entries(stored)) {
      if (key !== history) sources.push({ program: historyTitle(key), histories: { [key]: list } });
    }
    try {
      for (const p of await getProjectRuns({ data: {} })) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(p.histories);
        } catch {
          continue;
        }
        const histories = readHistories(parsed);
        delete histories[history];
        sources.push({ program: p.name, histories });
      }
    } catch {
      note =
        "Projects on disk couldn't be read, so only the runs this browser keeps were searched.";
    }
    const runs = newestRuns(sources);
    const hosts = [
      ...printRun(snapshotFromGraph(graph, THIS_MAP), THIS_MAP, ""),
      ...runs.flatMap(({ program, snap }) => printRun(snap, program)),
    ];
    const used = signals.filter((s) => !off.has(signalKey(s)));
    const found = findVariants(
      {
        signals: used,
        findings: row.findings.map((f) => f.title),
        history: "",
        address: row.address,
      },
      hosts,
      runs.length + 1,
    );
    setResult({ ...found, note });
    setBusy(false);
  }

  const toggle = (key: string) =>
    setOff((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const fresh = result?.hits.filter((h) => !h.alreadyFound) ?? [];

  return (
    <section className="mt-4 grid gap-1.5 text-xs" aria-label="Variants">
      <h3 className="text-xs tracking-widest text-muted uppercase">Variants</h3>
      <p className="text-pretty text-muted">
        Hosts in every program you have saved that are built like this one. What you found here may
        be there too.
      </p>
      <ul className="flex flex-wrap gap-1">
        {signals.map((s) => {
          const key = signalKey(s);
          const on = !off.has(key);
          return (
            <li key={key}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => toggle(key)}
                title={s.value}
                className={`max-w-full truncate rounded-full border px-2 py-0.5 ${
                  on ? "border-accent text-fg" : "border-line text-muted line-through"
                }`}
              >
                {signalText(s)}
                {result && on && ` · ${result.carriers[key] ?? 0}`}
              </button>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={() => void search()}
        disabled={busy || signals.every((s) => off.has(signalKey(s)))}
        className="flex min-h-9 w-fit items-center gap-1.5 rounded-lg border border-line px-3 text-fg hover:border-accent disabled:opacity-50"
      >
        <Search className="size-3.5" />
        {busy ? "Searching…" : "Find variants"}
      </button>
      {result && (
        <>
          <p className="text-pretty text-muted">
            {fresh.length
              ? `${fresh.length} ${fresh.length === 1 ? "host" : "hosts"} to try`
              : "No other host shares enough with this one"}{" "}
            in {result.runs} {result.runs === 1 ? "run" : "runs"} ({result.hosts} hosts).
            {result.hits.length > fresh.length &&
              ` ${result.hits.length - fresh.length} already ${
                result.hits.length - fresh.length === 1 ? "has" : "have"
              } a finding of the same name.`}
            {result.more > 0 && ` ${result.more} weaker matches left out.`}
          </p>
          {result.note && <p className="text-pretty text-muted">{result.note}</p>}
          {fresh.length > 0 && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  .writeText(fresh.map((h) => h.address).join("\n"))
                  .then(() => setCopied(true));
              }}
              className="flex min-h-9 w-fit items-center gap-1.5 rounded-lg border border-line px-3 text-muted hover:border-accent hover:text-fg"
            >
              <Copy className="size-3.5" />
              {copied ? "Copied" : "Copy the hosts to try"}
            </button>
          )}
          <ul className="grid gap-1">
            {result.hits.map((h) => (
              <li
                key={`${h.history}|${h.address}`}
                className={`rounded-lg border px-2.5 py-1.5 text-pretty ${
                  h.alreadyFound
                    ? "border-line text-muted opacity-70"
                    : "border-accent/50 text-muted"
                }`}
              >
                <span className="flex items-baseline justify-between gap-2">
                  {h.program === THIS_MAP ? (
                    <button
                      type="button"
                      onClick={() =>
                        onSelect(`${/^[\d.]+$|:/.test(h.address) ? "ip" : "dns"}:${h.address}`)
                      }
                      className="truncate text-fg underline decoration-line underline-offset-2 hover:decoration-accent"
                    >
                      {h.label}
                    </button>
                  ) : (
                    <span className="truncate text-fg">{h.label}</span>
                  )}
                  <span className="shrink-0 tabular-nums">{h.score}</span>
                </span>
                <span className="block truncate">
                  {h.program}
                  {h.alreadyFound && " · already found there"}
                </span>
                <span className="block">Same {h.shared.map(signalText).join(", ")}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

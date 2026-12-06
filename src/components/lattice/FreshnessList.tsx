/**
 * Duplicate risk, on the Nodes panel: how picked over each name in the map is, from public
 * records (freshness.ts), so the fresh ones can be looked at first. The lookup runs only on
 * request and never touches the target; what it found is kept for a week and shown again.
 */
import { ChevronDown, ChevronRight, Sprout } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { checkFreshness, getFreshness } from "@/lib/geo/api";
import {
  LEVEL_LABEL,
  MAX_FRESH_NAMES,
  checkedAgo,
  freshScore,
  type FreshCheck,
  type FreshName,
} from "@/lib/graph/freshness";

const LEVEL_CLASS = { low: "text-accent", medium: "text-fg", high: "text-muted" } as const;

export function FreshnessList({
  names,
  excluded,
  onSelect,
}: {
  names: FreshName[];
  /** Whether the scope rules exclude a name: those are never looked up. */
  excluded: (name: string) => boolean;
  onSelect: (nodeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [checks, setChecks] = useState<Record<string, FreshCheck>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const key = names.map((n) => n.name).join("\n");

  // What earlier checks found, from the data folder: no request leaves the machine.
  useEffect(() => {
    if (!key) return;
    let live = true;
    getFreshness({ data: { names: key.split("\n") } })
      .then((kept) => {
        if (!live) return;
        setChecks((prev) => {
          const next = { ...prev };
          for (const c of kept) if (!next[c.name] || next[c.name].at < c.at) next[c.name] = c;
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [key]);

  const now = Date.now();
  const scored = useMemo(
    () =>
      names
        .filter((n) => Object.hasOwn(checks, n.name))
        .map((n) => ({ n, check: checks[n.name], score: freshScore(checks[n.name].signals, now) }))
        .sort((a, b) => a.score.risk - b.score.risk || a.n.name.localeCompare(b.n.name)),
    // `now` moves every render; the order only needs the checks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [names, checks],
  );
  if (!names.length) return null;

  const allowed = names.filter((n) => !excluded(n.name));
  const leftOut = names.length - allowed.length;
  // Names never checked first, then the oldest checks.
  const batch = [...allowed]
    .sort((a, b) => (checks[a.name]?.at ?? 0) - (checks[b.name]?.at ?? 0))
    .slice(0, MAX_FRESH_NAMES);
  const fresh = scored.filter((s) => s.score.level === "low").length;

  const run = async () => {
    setBusy(true);
    setNote(null);
    try {
      const report = await checkFreshness({
        data: { items: batch.map((n) => ({ name: n.name, ips: n.ips.slice(0, 8) })) },
      });
      setChecks((prev) => {
        const next = { ...prev };
        for (const c of report.checked) next[c.name] = c;
        return next;
      });
      const u = report.unanswered;
      const missed = [
        u.certificates ? `crt.sh or Cert Spotter for ${u.certificates}` : "",
        u.archive ? `the Internet Archive for ${u.archive}` : "",
        u.shodan ? `Shodan for ${u.shodan} ${u.shodan === 1 ? "address" : "addresses"}` : "",
        u.lists ? "GitHub for the public program lists" : "",
      ].filter(Boolean);
      setNote(
        `Looked up ${report.checked.length}.` +
          (missed.length
            ? ` No answer from ${missed.join(", ")}: what it said last time is kept, else that part is left out of the score. Try again later.`
            : ""),
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : "The lookup failed.");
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
          Duplicate risk ({names.length})
        </span>
        <span className="tabular-nums">
          {scored.length ? `${fresh} fresh of ${scored.length} looked up` : "not looked up"}
        </span>
      </button>
      {open && (
        <>
          <p className="text-pretty text-muted">
            How many hunters have likely been over each name, from public records: when its first
            certificate was logged, whether the Internet Archive and Shodan have it, and whether a
            public bounty program lists it. Fresh names come first: a finding there is less likely
            to be a duplicate. A hint, not a promise.
          </p>
          {scored.length > 0 && (
            <ul className="grid gap-1">
              {scored.map(({ n, check, score }) => (
                <li key={n.name}>
                  <button
                    type="button"
                    onClick={() => onSelect(n.nodeId)}
                    title={`Looked up ${checkedAgo(check.at, now)}`}
                    className="w-full rounded-lg border border-line px-2.5 py-1.5 text-left hover:border-accent"
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-fg">{n.name}</span>
                      <span className={`shrink-0 ${LEVEL_CLASS[score.level]}`}>
                        {LEVEL_LABEL[score.level]}
                        {score.partial ? "?" : ""}
                      </span>
                    </span>
                    <span className="block text-pretty text-muted">
                      {score.reasons.join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-pretty text-muted">
            Looking up sends each name to crt.sh (or Cert Spotter) and the Internet Archive, its
            public addresses to Shodan, and downloads the public program lists from GitHub. Nothing
            goes to the target.
            {leftOut
              ? ` ${leftOut} ${leftOut === 1 ? "name your scope rules exclude is" : "names your scope rules exclude are"} left out.`
              : ""}
            {allowed.length > batch.length
              ? ` ${MAX_FRESH_NAMES} at a time, the ones never looked up first.`
              : ""}
          </p>
          <button
            type="button"
            disabled={busy || !batch.length}
            onClick={() => void run()}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-full border border-line text-fg hover:bg-surface-2 disabled:opacity-50"
          >
            <Sprout className="size-4" />
            {busy
              ? "Looking up… (a minute or two)"
              : `Look up ${batch.length} ${batch.length === 1 ? "name" : "names"}`}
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

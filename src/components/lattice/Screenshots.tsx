/**
 * Web page screenshots on the page (see src/lib/shots). Nothing is taken until someone picks
 * pages and ticks that they may test them: from a host's details, or for the hosts ticked in
 * the table. Pages the scope rules exclude are never offered.
 */
import { Camera, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { describeProgram, type ProgramRules } from "@/lib/scan/program";
import { getShotImage, getShots, takeShots } from "@/lib/scan/api";
import { MAX_SHOT_URLS, reportText, type ShotEntry, type ShotReport } from "@/lib/shots/shots";

type Common = {
  program?: ProgramRules;
  /** The set's scope rules, sent so the server checks each page against them too. */
  scopeRules: string;
  /** Whether the scope rules exclude a host name: its pages are never taken. */
  excluded: (host: string) => boolean;
};

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Take a batch, with the permission tick and a line saying how it went. */
function useTake(urls: string[], { program, scopeRules, excluded }: Common) {
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const kept = urls.filter((u) => !excluded(hostOf(u)));
  const batch = kept.slice(0, MAX_SHOT_URLS);
  const take = async (): Promise<ShotReport | null> => {
    setBusy(true);
    setNote(null);
    try {
      const report = await takeShots({
        data: {
          urls: batch,
          authorized: true,
          program,
          scopeRules: scopeRules.trim() ? scopeRules : undefined,
        },
      });
      const problems = report.results.filter((r) => r.note && r.state !== "same");
      setNote(
        [
          reportText(report),
          ...problems.slice(0, 3).map((r) => `${hostOf(r.url)}: ${r.note}`),
        ].join(" "),
      );
      return report;
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Screenshots failed.");
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { allowed, setAllowed, busy, note, kept, batch, take };
}

function Consent({
  allowed,
  onAllowed,
  count,
  leftOut,
  over,
  program,
}: {
  allowed: boolean;
  onAllowed: (v: boolean) => void;
  count: number;
  leftOut: number;
  over: number;
  program?: ProgramRules;
}) {
  const rules = describeProgram(program);
  return (
    <>
      <p className="text-pretty text-muted">
        Opens {count === 1 ? "this page" : `these ${count} pages`} in a browser on this computer and
        keeps a picture. Each page may only load from its own host: requests to anything else are
        held back. A page is kept again only when it looks different.
        {rules ? ` ${rules}` : ""}
        {leftOut
          ? ` ${leftOut} excluded by your scope rules ${leftOut === 1 ? "is" : "are"} left out.`
          : ""}
        {over ? ` Only the first ${MAX_SHOT_URLS} are taken at once.` : ""}
      </p>
      <label className="flex items-start gap-2 text-fg">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={allowed}
          onChange={(e) => onAllowed(e.target.checked)}
        />
        I own these hosts or have permission to test them.
      </label>
    </>
  );
}

/** A picture shown large, over everything, until closed. */
function Viewer({ src, caption, onClose }: { src: string; caption: string; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div
      role="dialog"
      aria-label={caption}
      className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-6"
      onClick={onClose}
    >
      <figure className="grid max-h-full max-w-6xl gap-2" onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={caption} className="max-h-[80vh] rounded-lg border border-line" />
        <figcaption className="flex items-center justify-between gap-3 text-xs text-muted">
          <span className="truncate">{caption}</span>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-fg hover:bg-surface-2"
          >
            <X className="size-3.5" /> Close
          </button>
        </figcaption>
      </figure>
    </div>
  );
}

/** One page's kept images: the newest as a thumbnail, older ones by date. */
function PageShots({ entry }: { entry: ShotEntry }) {
  const versions = [...entry.versions].reverse();
  const [pick, setPick] = useState(versions[0]?.at);
  const [src, setSrc] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const v = versions.find((x) => x.at === pick) ?? versions[0];
  useEffect(() => {
    if (!v) return;
    let live = true;
    setSrc(null);
    void getShotImage({ data: { url: entry.url, at: v.at } }).then((s) => live && setSrc(s));
    return () => {
      live = false;
    };
  }, [entry.url, v]);
  if (!v) {
    return entry.problem ? (
      <p className="text-pretty text-muted">
        <span className="text-fg">{entry.url}</span>: {entry.problem}
      </p>
    ) : null;
  }
  const changed = versions.length > 1 && v === versions[0];
  return (
    <div className="grid gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-fg">{entry.url}</span>
        {changed && <span className="shrink-0 text-[#ffb547]">looks different</span>}
      </div>
      <button
        type="button"
        onClick={() => src && setBig(true)}
        className="overflow-hidden rounded-lg border border-line hover:border-accent"
        aria-label={`Show the screenshot of ${entry.url} large`}
      >
        {src ? (
          <img src={src} alt={`Screenshot of ${entry.url}`} className="block w-full" />
        ) : (
          <span className="grid aspect-[16/10] place-items-center text-muted">
            <Loader2 className="size-4 animate-spin" />
          </span>
        )}
      </button>
      <span className="text-muted">
        {[v.title ? `"${v.title}"` : null, v.status ? `status ${v.status}` : null, when(v.at)]
          .filter(Boolean)
          .join(" · ")}
        {entry.checkedAt !== v.at ? ` · same look on ${when(entry.checkedAt)}` : ""}
      </span>
      {versions.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {versions.map((x) => (
            <button
              key={x.at}
              type="button"
              aria-pressed={x === v}
              onClick={() => setPick(x.at)}
              className={
                "rounded-full border px-2 py-0.5 " +
                (x === v ? "border-accent text-fg" : "border-line text-muted hover:text-fg")
              }
            >
              {when(x.at)}
            </button>
          ))}
        </div>
      )}
      {entry.problem && <span className="text-muted">Last try: {entry.problem}</span>}
      {big && src && (
        <Viewer src={src} caption={`${entry.url} · ${when(v.at)}`} onClose={() => setBig(false)} />
      )}
    </div>
  );
}

/** The Screenshots section of a host's details. */
export function ShotPanel({ urls, ...common }: Common & { urls: string[] }) {
  const t = useTake(urls, common);
  const [entries, setEntries] = useState<ShotEntry[]>([]);
  const [asking, setAsking] = useState(false);
  const key = urls.join(" ");
  const reload = useCallback(() => {
    if (!urls.length) return;
    void getShots({ data: { urls } })
      .then(setEntries)
      .catch(() => setEntries([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(reload, [reload]);
  if (!urls.length) return null;
  const leftOut = urls.length - t.kept.length;

  return (
    <section className="mt-4 grid gap-2 text-xs">
      <h3 className="text-xs tracking-widest text-muted uppercase">
        Screenshots · {entries.filter((e) => e.versions.length).length}/{urls.length}
      </h3>
      {entries.map((e) => (
        <PageShots key={e.url + e.versions.length} entry={e} />
      ))}
      {!t.kept.length ? (
        <p className="text-muted">Your scope rules exclude every page here.</p>
      ) : !asking ? (
        <button
          type="button"
          onClick={() => setAsking(true)}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-full border border-line text-sm text-fg hover:bg-surface-2"
        >
          <Camera className="size-4" />
          {entries.some((e) => e.versions.length) ? "Take again" : "Take screenshots"}
        </button>
      ) : (
        <>
          <Consent
            allowed={t.allowed}
            onAllowed={t.setAllowed}
            count={t.batch.length}
            leftOut={leftOut}
            over={t.kept.length - t.batch.length}
            program={common.program}
          />
          <button
            type="button"
            disabled={!t.allowed || t.busy}
            onClick={() =>
              void t.take().then(() => {
                reload();
                setAsking(false);
              })
            }
            className="inline-flex h-9 items-center justify-center gap-2 rounded-full border border-line text-sm text-fg hover:bg-surface-2 disabled:opacity-60"
          >
            {t.busy ? <Loader2 className="size-4 animate-spin" /> : <Camera className="size-4" />}
            {t.busy ? "Taking…" : "Take them"}
          </button>
        </>
      )}
      {t.note && <p className="text-pretty text-muted">{t.note}</p>}
    </section>
  );
}

/** The table's Screenshots action for the ticked hosts. */
export function ShotAction({ urls, ...common }: Common & { urls: string[] }) {
  const [open, setOpen] = useState(false);
  const t = useTake(urls, common);
  if (!open) {
    return (
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
        onClick={() => setOpen(true)}
        title={urls.length ? undefined : "None of the ticked hosts has a web page."}
        disabled={!urls.length}
      >
        <Camera className="size-3.5" /> Screenshots ({urls.length})
      </button>
    );
  }
  return (
    <div className="grid w-full gap-1.5 rounded-lg border border-line p-2">
      <Consent
        allowed={t.allowed}
        onAllowed={t.setAllowed}
        count={t.batch.length}
        leftOut={urls.length - t.kept.length}
        over={t.kept.length - t.batch.length}
        program={common.program}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!t.allowed || t.busy || !t.batch.length}
          onClick={() => void t.take()}
          className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 hover:bg-surface-2 disabled:opacity-60"
        >
          {t.busy ? <Loader2 className="size-3.5 animate-spin" /> : <Camera className="size-3.5" />}
          {t.busy ? "Taking…" : `Take ${t.batch.length}`}
        </button>
        <button type="button" className="text-muted hover:text-fg" onClick={() => setOpen(false)}>
          Cancel
        </button>
        {t.note && <span className="text-pretty text-muted">{t.note}</span>}
      </div>
    </div>
  );
}

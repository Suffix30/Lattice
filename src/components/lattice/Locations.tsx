/**
 * Where hosts are placed from: the city database in Lattice's data folder (its month, size and
 * a button to download or update it) and whether addresses it doesn't know are looked up online.
 */
import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { fetchCityDb, getCityDb } from "@/lib/geo/api";
import type { CityDbStatus } from "@/lib/geo/city.server";
import { geoOnline, setGeoOnline } from "@/lib/geo/prefs";

const mb = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

export function Locations({ onChanged }: { onChanged: () => void }) {
  const [db, setDb] = useState<CityDbStatus | null>(null);
  const [online, setOnline] = useState(geoOnline);
  const [failed, setFailed] = useState<string | null>(null);
  /** Bumped by the Download button, to start watching again. */
  const [round, setRound] = useState(0);

  const changed = useRef(onChanged);
  changed.current = onChanged;

  // Ask how the database is doing. Until it is here, and while it downloads (from the button,
  // or by itself the first time hosts are placed), ask again every second or two.
  useEffect(() => {
    let stop = false;
    let timer = 0;
    let wasHere: boolean | null = null;
    const poll = async () => {
      try {
        const s = await getCityDb({ data: {} });
        if (stop) return;
        setDb(s);
        // It just arrived: place the hosts on screen again, to the city.
        if (wasHere === false && s.present && s.progress == null) changed.current();
        wasHere = s.present && s.progress == null;
        if (!wasHere && !s.error) timer = window.setTimeout(poll, s.progress != null ? 1000 : 2000);
      } catch {
        if (!stop) setFailed("Lattice's server didn't answer.");
      }
    };
    void poll();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [round]);

  const download = async () => {
    setFailed(null);
    try {
      const s = await fetchCityDb({ data: {} });
      // fetchCityDb answers before the first bytes arrive: show it as started, and watch it.
      setDb({ ...s, present: false, progress: s.progress ?? 0 });
      setRound((n) => n + 1);
    } catch {
      setFailed("Lattice's server didn't answer.");
    }
  };

  const busy = db?.progress != null;
  return (
    <section
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 border-t border-line pt-4"
      aria-label="Locations"
    >
      <h3 className="text-[11px] tracking-widest text-muted uppercase">Locations</h3>
      <p className="text-pretty text-muted">
        Hosts are placed to the city with DB-IP&apos;s free city database, kept in Lattice&apos;s
        data folder and read on this machine. Without it they land at their country&apos;s centre.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void download()}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs text-fg hover:border-accent disabled:opacity-60"
        >
          <Download className="size-3.5" />
          {busy
            ? `Downloading… ${Math.round((db?.progress ?? 0) * 100)}%`
            : db?.present
              ? "Update the city database"
              : "Download the city database"}
        </button>
        <span className="text-muted tabular-nums">
          {db == null
            ? "…"
            : db.present
              ? `${db.month ?? "Downloaded"} · ${mb(db.bytes)}`
              : "Not downloaded yet · about 130 MB"}
        </span>
      </div>
      {(db?.error || failed) && (
        <p className="text-pretty text-muted" role="alert">
          {failed ?? `The download failed: ${db?.error}`}
        </p>
      )}
      <label className="flex items-start gap-2 text-fg">
        <input
          type="checkbox"
          className="mt-0.5 accent-[var(--color-accent)]"
          checked={online}
          onChange={(e) => {
            setOnline(e.target.checked);
            setGeoOnline(e.target.checked);
            onChanged();
          }}
        />
        <span className="min-w-0">
          Look up the rest online
          <span className="block text-pretty text-muted">
            Public addresses the database doesn&apos;t place are sent to ip-api.com, at most 1,500 a
            minute. Private addresses are never sent.
          </span>
        </span>
      </label>
    </section>
  );
}

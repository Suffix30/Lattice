import { Crosshair, MapPin, Search, X } from "lucide-react";
// Crosshair is shared by the "Locate my connection" button and the inspector's "Fly to it".
import { ExposurePanel } from "@/components/lattice/ExposurePanel";
import { ScopeControl } from "@/components/lattice/ScopeControl";
import type { Enrichment } from "@/lib/enrich";
import type { ScopeState } from "@/lib/graph/scope";
import type { ScopeInfo } from "@/lib/graph/scoperules";
import { isIp } from "@/lib/geo/geoip";
import { isPublicIp } from "@/lib/scan/target";
import { exposureOf, hostColor, type Exposure, type GeoHost } from "@/lib/geo/types";

const LABEL: Record<Exposure, string> = { risky: "Risky", notable: "Notable", info: "Open" };

function Dot({ host }: { host: GeoHost }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ background: hostColor(host) }}
    />
  );
}

/** Search and browse the located hosts (the Nodes panel, in a world view). */
export function GeoNodes({
  hosts,
  query,
  onQuery,
  selectedId,
  onSelect,
  onLookup,
  onLocateMe,
  lookupBusy,
  note,
  inputRef,
}: {
  hosts: GeoHost[];
  query: string;
  onQuery: (q: string) => void;
  selectedId: string | null;
  onSelect: (host: GeoHost) => void;
  /** Look up an IP that isn't loaded and drop it on the map. */
  onLookup: (ip: string) => void;
  /** Place this connection's public exit (the VPN exit, if one is on). */
  onLocateMe: () => void;
  lookupBusy: boolean;
  /** A message from the last lookup (e.g. "couldn't locate"). */
  note: string | null;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const raw = query.trim();
  const q = raw.toLowerCase();
  const loaded = hosts.some((h) => h.ip === raw);
  // Only public addresses are ever sent to the lookup service.
  const canLookup = isIp(raw) && isPublicIp(raw) && !loaded;
  const notPublic = isIp(raw) && !isPublicIp(raw) && !loaded;
  const matched = q
    ? hosts.filter((h) =>
        [h.ip, h.label, h.city, h.country, h.org, h.ports.join(" "), (h.notes ?? []).join(" ")]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : hosts;
  const order: Record<Exposure, number> = { risky: 0, notable: 1, info: 2 };
  const sorted = [...matched].sort((a, b) => {
    const d = order[exposureOf(a.ports)] - order[exposureOf(b.ports)];
    return d || a.label.localeCompare(b.label);
  });

  return (
    <div className="grid gap-3 text-xs">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Enter only picks a loaded host. A lookup sends the address out, so it takes
              // the button.
              e.preventDefault();
              if (sorted[0]) onSelect(sorted[0]);
            } else if (e.key === "Escape") {
              e.stopPropagation();
              onQuery("");
            }
          }}
          placeholder="Search, or paste an IP to look up"
          aria-label="Search located hosts, or look up an IP"
          autoComplete="off"
          spellCheck={false}
          className="h-10 w-full rounded-full border border-line bg-bg pr-10 pl-9 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => onQuery("")}
            className="absolute top-1/2 right-1 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted hover:text-fg"
          >
            <X className="size-4" />
          </button>
        )}
      </div>
      {canLookup && (
        <button
          type="button"
          onClick={() => onLookup(raw)}
          disabled={lookupBusy}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-accent px-4 text-sm text-accent-ink disabled:opacity-60"
        >
          <MapPin className="size-4" /> {lookupBusy ? "Locating…" : `Look up ${raw}`}
        </button>
      )}
      {notPublic && (
        <p className="text-pretty text-fg">
          {raw} is a private or reserved address. No lookup service can place it, so it isn’t sent
          anywhere.
        </p>
      )}
      <button
        type="button"
        onClick={onLocateMe}
        disabled={lookupBusy}
        className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-line text-sm text-fg hover:bg-surface-2 disabled:opacity-60"
      >
        <Crosshair className="size-4" /> {lookupBusy ? "Locating…" : "Locate my connection"}
      </button>
      {note && <p className="text-pretty text-fg">{note}</p>}
      <p className="text-pretty text-[11px] leading-relaxed text-muted">
        A lookup or “Locate my connection” sends that one IP to a geolocation service for a
        city-level fix. Imported scans are placed offline and stay on your machine.
      </p>
      <p className="text-muted tabular-nums">
        {hosts.length === 0
          ? "Paste a public IP above to place it on the map, or import a Shodan/Censys export."
          : q
            ? `${sorted.length} of ${hosts.length} hosts match.`
            : `${hosts.length} located hosts. Click one to fly to it.`}
      </p>
      <ul className="grid">
        {sorted.map((h) => (
          <li key={h.id}>
            <button
              type="button"
              onClick={() => onSelect(h)}
              className={
                "flex min-h-10 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 " +
                (h.id === selectedId ? "bg-surface-2" : "")
              }
            >
              <Dot host={h} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-fg">{h.label}</span>
                <span className="block truncate text-muted">
                  {[h.city, h.country].filter(Boolean).join(", ") || "—"}
                  {h.ports.length ? ` · ${h.ports.slice(0, 6).join(", ")}` : ""}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The details column for a selected located host. */
export function GeoInspector({
  host,
  width,
  name,
  onRename,
  scopeInfo,
  rulesOn,
  onScope,
  enrichment,
  onEnrich,
  enrichBusy,
  onClose,
  onFocus,
  origin,
}: {
  host: GeoHost;
  width: number;
  /** The custom name set for this host, or "" if none. */
  name: string;
  onRename: (address: string, name: string) => void;
  scopeInfo: ScopeInfo | undefined;
  rulesOn: boolean;
  onScope: (state: ScopeState | null) => void;
  enrichment: Enrichment | null;
  onEnrich: () => void;
  enrichBusy: boolean;
  onClose: () => void;
  onFocus: () => void;
  /** For a CDN address: the search for the real servers behind it. */
  origin?: React.ReactNode;
}) {
  const exposure = exposureOf(host.ports);
  const rows: Array<[string, string]> = [];
  if (host.ip !== host.label) rows.push(["Address", host.ip]);
  if (host.city) rows.push(["City", host.city]);
  if (host.region) rows.push(["Region", host.region]);
  if (host.country) rows.push(["Country", host.country]);
  if (host.org) rows.push(["Org", host.org]);
  if (host.cdn) rows.push(["CDN", host.cdn]);
  if (host.originOf?.length) rows.push(["Real server of", host.originOf.join(", ")]);
  rows.push(["Ports", host.ports.join(", ") || "—"]);

  return (
    <aside
      style={{ "--w": `${width}px` } as React.CSSProperties}
      className="lattice-rise flex max-h-[45dvh] w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface text-fg sm:max-h-none sm:w-(--w)"
      aria-label="Host details"
    >
      <div className="flex items-start justify-between gap-3 px-4 pt-3 sm:pt-4">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-xs tracking-widest text-muted uppercase">
            <Dot host={host} /> {LABEL[exposure]} host
          </p>
          <h2 className="font-display text-2xl leading-tight break-all text-fg">{host.label}</h2>
          <p className="mt-1 text-sm text-muted">
            {[host.city, host.region, host.country].filter(Boolean).join(", ") || "Located"}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="grid size-11 shrink-0 place-items-center rounded-full border border-line text-fg hover:bg-surface-2"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-4">
        <label className="mb-3 grid gap-1.5">
          <span className="text-xs tracking-widest text-muted uppercase">Name</span>
          <input
            key={host.id}
            defaultValue={name}
            onChange={(e) => onRename(host.ip, e.target.value)}
            placeholder={`Name this host (e.g. Pi5) — ${host.ip}`}
            aria-label={`Name for ${host.ip}`}
            autoComplete="off"
            spellCheck={false}
            className="h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent"
          />
        </label>
        <dl>
          {rows.map(([k, v]) => (
            <div
              key={k}
              className="flex items-baseline justify-between gap-4 border-t border-line py-2 text-sm"
            >
              <dt className="text-muted">{k}</dt>
              <dd className="text-right break-all text-fg">{v}</dd>
            </div>
          ))}
        </dl>
        {host.notes && host.notes.length > 0 && (
          <>
            <h3 className="mt-4 text-xs tracking-widest text-muted uppercase">Findings</h3>
            <ul className="mt-2 grid gap-1">
              {host.notes.map((n) => (
                <li key={n} className="rounded-lg border border-line px-3 py-2 text-sm text-fg">
                  {n}
                </li>
              ))}
            </ul>
          </>
        )}
        <ScopeControl info={scopeInfo} rulesOn={rulesOn} onSet={onScope} />
        <ExposurePanel
          ip={isPublicIp(host.ip) ? host.ip : null}
          enrichment={enrichment}
          busy={enrichBusy}
          onEnrich={onEnrich}
        />
        <button
          type="button"
          onClick={onFocus}
          className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-full border border-line text-sm text-fg hover:bg-surface-2"
        >
          <Crosshair className="size-4" /> Fly to it
        </button>
        {host.cdn && (
          <p className="mt-3 rounded-lg border border-line px-3 py-2 text-xs text-pretty text-muted">
            This address is on {host.cdn}&apos;s network: it shows where {host.cdn} answers, not
            where the site runs.
          </p>
        )}
        {host.cdn && origin}
        <p className="mt-2 text-xs text-pretty text-muted">
          {host.precision === "country"
            ? "Placed only to its country: download the city database under Data for the city."
            : "Location is approximate: usually the right city, sometimes off."}
        </p>
      </div>
    </aside>
  );
}

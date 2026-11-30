import { Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { cpeLabel, type Enrichment } from "@/lib/enrich";

const RISK = "#ff5a6a";
const OK = "#5ee6a0";

/**
 * Opt-in exposure check for one public host, shown in its details panel. Before the person
 * clicks, nothing is sent. After, it shows what Shodan's free InternetDB knows: CVEs, software,
 * tags and ports.
 */
export function ExposurePanel({
  ip,
  enrichment,
  busy,
  onEnrich,
}: {
  /** The public IP to check, or null when the host has none (private / hostname only). */
  ip: string | null;
  enrichment: Enrichment | null;
  busy: boolean;
  onEnrich: () => void;
}) {
  if (!ip) return null;

  if (!enrichment) {
    return (
      <div className="mt-4 grid gap-1.5">
        <button
          type="button"
          onClick={onEnrich}
          disabled={busy}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-line text-sm text-fg hover:bg-surface-2 disabled:opacity-60"
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <ShieldAlert className="size-4" />}
          {busy ? "Checking…" : "Check exposure"}
        </button>
        <p className="text-xs text-pretty text-muted">
          Asks Shodan's free InternetDB what it has seen on {ip} — sends this one address to that
          service.
        </p>
      </div>
    );
  }

  const e = enrichment;
  return (
    <div className="mt-4 grid gap-2">
      <h3 className="flex items-center gap-2 text-xs tracking-widest text-muted uppercase">
        {e.vulns.length ? (
          <ShieldAlert className="size-3.5" style={{ color: RISK }} />
        ) : (
          <ShieldCheck className="size-3.5" style={{ color: OK }} />
        )}
        Exposure
      </h3>
      {e.vulns.length ? (
        <div className="grid gap-1.5">
          <p className="text-sm" style={{ color: RISK }}>
            {e.vulns.length} known {e.vulns.length === 1 ? "vulnerability" : "vulnerabilities"}
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {e.vulns.map((cve) => (
              <li key={cve}>
                <a
                  href={`https://nvd.nist.gov/vuln/detail/${encodeURIComponent(cve)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-full border px-2.5 py-1 text-xs hover:underline"
                  style={{ borderColor: `${RISK}66`, color: RISK }}
                >
                  {cve}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-muted">No known CVEs in Shodan's data.</p>
      )}
      {e.cpes.length > 0 && (
        <div>
          <p className="text-xs text-muted">Software</p>
          <p className="text-sm text-pretty text-fg">{e.cpes.map(cpeLabel).join(", ")}</p>
        </div>
      )}
      {e.tags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {e.tags.map((t) => (
            <li key={t} className="rounded-full border border-line px-2.5 py-1 text-xs text-muted">
              {t}
            </li>
          ))}
        </ul>
      )}
      {e.ports.length > 0 && (
        <p className="text-xs text-pretty text-muted">Ports Shodan saw: {e.ports.join(", ")}</p>
      )}
      <p className="text-xs text-muted">from Shodan InternetDB (free, keyless)</p>
    </div>
  );
}

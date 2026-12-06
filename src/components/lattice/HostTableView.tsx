import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { useMemo, useState, type ComponentProps } from "react";
import { ShotAction } from "@/components/lattice/Screenshots";
import { CopyFindingMarkdown, TableExport } from "@/components/lattice/TableExport";
import { own } from "@/lib/dict";
import type { HostFinding, MapHost } from "@/lib/graph/hosttable";
import type { Labels } from "@/lib/graph/labels";
import type { ScopeState } from "@/lib/graph/scope";
import type { ScopeInfo } from "@/lib/graph/scoperules";
import { countPorts, reasonsFor, scoreOf, type Reason } from "@/lib/graph/worthalook";
import { pickUrls } from "@/lib/shots/shots";

type Tab = "look" | "hosts" | "services" | "findings";
type Dir = 1 | -1;

/** Rows drawn at once; a filter narrows the rest. */
const SHOWN = 500;

const SEV_COLOR: Record<string, string> = {
  CRITICAL: "#ff5a6a",
  HIGH: "#ff5a6a",
  MEDIUM: "#ffb703",
  LOW: "#35d0c4",
  INFO: "#7f9c98",
};

type Row = {
  key: string;
  host: MapHost;
  /** Cells, by column id: what is shown and what is sorted on. */
  cells: Record<string, { text: string; sort: string | number }>;
  reasons?: Reason[];
  severity?: string;
  /** On the Services tab, the port; on the Findings tab, the finding. */
  port?: number;
  finding?: HostFinding;
};

type Column = { id: string; label: string; numeric?: boolean };

const COLUMNS: Record<Tab, Column[]> = {
  look: [
    { id: "score", label: "Score", numeric: true },
    { id: "host", label: "Host" },
    { id: "why", label: "Why" },
    { id: "scope", label: "Scope" },
  ],
  hosts: [
    { id: "host", label: "Host" },
    { id: "names", label: "Names" },
    { id: "ports", label: "Ports", numeric: true },
    { id: "services", label: "Services" },
    { id: "findings", label: "Findings", numeric: true },
    { id: "where", label: "Where" },
    { id: "scope", label: "Scope" },
  ],
  services: [
    { id: "host", label: "Host" },
    { id: "port", label: "Port", numeric: true },
    { id: "service", label: "Service" },
    { id: "scope", label: "Scope" },
  ],
  findings: [
    { id: "severity", label: "Severity" },
    { id: "finding", label: "Finding" },
    { id: "host", label: "Host" },
    { id: "detail", label: "Detail" },
    { id: "scope", label: "Scope" },
  ],
};

const SEV_ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];

/**
 * Every host as a table you can sort, filter and select from: the triage view for a scan too
 * big to read as a graph. Built from the same host table as the report and Copy as.
 */
export function HostTableView({
  hosts,
  labels,
  scopeInfo,
  rulesOn,
  hideOut,
  vulns,
  fresh,
  changed,
  takeover,
  origins,
  undrawn = 0,
  shots,
  onOpen,
  onScope,
}: {
  hosts: MapHost[];
  labels: Labels;
  scopeInfo: Record<string, ScopeInfo>;
  rulesOn: boolean;
  hideOut: boolean;
  vulns: Record<string, string[]>;
  fresh: Set<string>;
  changed: Set<string>;
  /** Names that look open to subdomain takeover. */
  takeover?: Set<string>;
  /** Addresses that may be the real server behind CDN names. */
  origins?: Map<string, string>;
  /** Hosts in the table that did not fit on the map. */
  undrawn?: number;
  /** What screenshots of the ticked hosts' pages may take. */
  shots: Omit<ComponentProps<typeof ShotAction>, "urls">;
  onOpen: (host: MapHost) => void;
  onScope: (addresses: string[], state: ScopeState | null) => void;
}) {
  const [tab, setTab] = useState<Tab>("look");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: Dir } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState<string | null>(null);

  const visibleHosts = useMemo(
    () => (hideOut ? hosts.filter((h) => own(scopeInfo, h.address)?.state !== "out") : hosts),
    [hosts, hideOut, scopeInfo],
  );

  const scopeText = (h: MapHost) => {
    const info = own(scopeInfo, h.address);
    if (!info || info.state === "unlisted") return rulesOn ? "Unlisted" : "—";
    const word = info.state === "in" ? "In" : "Out";
    return info.by === "mark" ? `${word} (marked)` : word;
  };
  const hostText = (h: MapHost) => {
    const name = own(labels, h.address);
    return name
      ? `${name} · ${h.address}`
      : h.label !== h.address
        ? `${h.label} · ${h.address}`
        : h.address;
  };

  const all = useMemo(() => {
    const ctx = {
      vulns,
      fresh,
      changed,
      portCounts: countPorts(visibleHosts),
      hostCount: visibleHosts.length,
      takeover,
      origins,
    };
    const look: Row[] = [];
    const hostRows: Row[] = [];
    const services: Row[] = [];
    const findings: Row[] = [];
    for (const h of visibleHosts) {
      const scope = scopeText(h);
      const host = hostText(h);
      const reasons = reasonsFor(h, ctx);
      if (reasons.length) {
        look.push({
          key: h.address,
          host: h,
          reasons,
          cells: {
            score: { text: String(scoreOf(reasons)), sort: scoreOf(reasons) },
            host: { text: host, sort: host },
            why: { text: reasons.map((r) => r.text).join(" · "), sort: reasons[0].weight },
            scope: { text: scope, sort: scope },
          },
        });
      }
      const svc = h.ports.map((p) => (h.services[p] ? `${p} ${h.services[p]}` : String(p)));
      hostRows.push({
        key: h.address,
        host: h,
        cells: {
          host: { text: host, sort: host },
          names: { text: h.names.join(", "), sort: h.names.join(",") },
          ports: { text: h.ports.join(", "), sort: h.ports.length },
          services: { text: svc.join(", "), sort: svc.join(",") },
          findings: {
            text: h.findings.length ? String(h.findings.length) : "",
            sort: h.findings.length,
          },
          where: { text: h.where, sort: h.where },
          scope: { text: scope, sort: scope },
        },
      });
      for (const p of h.ports) {
        services.push({
          key: `${h.address}:${p}`,
          host: h,
          port: p,
          cells: {
            host: { text: host, sort: host },
            port: { text: String(p), sort: p },
            service: { text: h.services[p] ?? "", sort: h.services[p] ?? "" },
            scope: { text: scope, sort: scope },
          },
        });
      }
      for (const f of h.findings) {
        findings.push({
          key: `${h.address}|${f.id}`,
          host: h,
          finding: f,
          severity: f.severity,
          cells: {
            severity: { text: f.severity, sort: SEV_ORDER.indexOf(f.severity) },
            finding: { text: f.title, sort: f.title },
            host: { text: host, sort: host },
            detail: { text: f.detail, sort: f.detail },
            scope: { text: scope, sort: scope },
          },
        });
      }
    }
    look.sort((a, b) => Number(b.cells.score.sort) - Number(a.cells.score.sort));
    findings.sort((a, b) => Number(a.cells.severity.sort) - Number(b.cells.severity.sort));
    return { look, hosts: hostRows, services, findings };
    // scopeText and hostText read labels, scopeInfo and rulesOn, listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleHosts, labels, scopeInfo, rulesOn, vulns, fresh, changed, takeover, origins]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = all[tab];
    if (q)
      list = list.filter((r) =>
        Object.values(r.cells).some((c) => c.text.toLowerCase().includes(q)),
      );
    if (sort) {
      const { col, dir } = sort;
      list = [...list].sort((a, b) => {
        const x = a.cells[col]?.sort ?? "";
        const y = b.cells[col]?.sort ?? "";
        const d =
          typeof x === "number" && typeof y === "number"
            ? x - y
            : String(x).localeCompare(String(y));
        return d * dir;
      });
    }
    return list;
  }, [all, tab, query, sort]);

  const shown = rows.slice(0, SHOWN);
  const selectedHosts = [
    ...new Set(rows.filter((r) => selected.has(r.key)).map((r) => r.host.address)),
  ];
  const allShownSelected = shown.length > 0 && shown.every((r) => selected.has(r.key));

  const toggle = (key: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const toggleAll = () =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (allShownSelected) for (const r of shown) next.delete(r.key);
      else for (const r of shown) next.add(r.key);
      return next;
    });
  const copy = async (what: "addresses" | "hostports") => {
    const picked = rows.filter((r) => selected.has(r.key));
    const lines =
      what === "addresses"
        ? selectedHosts
        : [
            ...new Set(
              picked.flatMap((r) =>
                tab === "services" ? [r.key] : r.host.ports.map((p) => `${r.host.address}:${p}`),
              ),
            ),
          ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(`${lines.length} copied`);
    } catch {
      setCopied("Couldn't copy: the browser said no.");
    }
    window.setTimeout(() => setCopied(null), 2000);
  };

  const TABS: Array<{ id: Tab; label: string }> = [
    { id: "look", label: `Worth a look (${all.look.length})` },
    { id: "hosts", label: `Hosts (${all.hosts.length})` },
    { id: "services", label: `Services (${all.services.length})` },
    { id: "findings", label: `Findings (${all.findings.length})` },
  ];

  return (
    <div className="absolute inset-0 flex flex-col gap-3 overflow-hidden p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Table" className="flex flex-wrap gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => {
                setTab(t.id);
                setSort(null);
                setSelected(new Set());
              }}
              className={
                "h-9 rounded-full px-3 text-xs " +
                (tab === t.id
                  ? "bg-accent text-accent-ink"
                  : "border border-line text-muted hover:text-fg")
              }
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="relative ml-auto w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter rows"
            aria-label="Filter the table"
            spellCheck={false}
            className="h-9 w-full rounded-full border border-line bg-bg pr-9 pl-9 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear the filter"
              onClick={() => setQuery("")}
              className="absolute top-1/2 right-1 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted hover:text-fg"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      </div>

      {undrawn > 0 && (
        <p className="text-xs text-muted">
          {undrawn} {undrawn === 1 ? "host is" : "hosts are"} in this table but not drawn on the
          map.
        </p>
      )}

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs">
          <span className="text-fg tabular-nums">
            {selectedHosts.length} {selectedHosts.length === 1 ? "host" : "hosts"} selected
          </span>
          <button
            type="button"
            className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
            onClick={() => onScope(selectedHosts, "in")}
          >
            Mark in scope
          </button>
          <button
            type="button"
            className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
            onClick={() => onScope(selectedHosts, "out")}
          >
            Mark out of scope
          </button>
          <button
            type="button"
            className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
            onClick={() => onScope(selectedHosts, null)}
          >
            Clear marks
          </button>
          <button
            type="button"
            className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
            onClick={() => void copy("addresses")}
          >
            Copy addresses
          </button>
          <button
            type="button"
            className="rounded-full border border-line px-2.5 py-1 hover:bg-surface-2"
            onClick={() => void copy("hostports")}
          >
            Copy host:port
          </button>
          <ShotAction
            key={selectedHosts.join(" ")}
            urls={pickUrls(rows.filter((r) => selected.has(r.key)).flatMap((r) => r.host.web))}
            {...shots}
          />
          <button
            type="button"
            className="text-muted hover:text-fg"
            onClick={() => setSelected(new Set())}
          >
            Clear selection
          </button>
          {copied && <span className="text-muted">{copied}</span>}
        </div>
      )}

      {tab === "services" && (
        <TableExport
          what="services"
          items={rows.flatMap((r) =>
            r.port === undefined ? [] : [{ host: r.host, port: r.port }],
          )}
          scopeInfo={scopeInfo}
          hideOut={hideOut}
        />
      )}
      {tab === "findings" && (
        <TableExport
          what="findings"
          items={rows.flatMap((r) => (r.finding ? [{ host: r.host, finding: r.finding }] : []))}
          scopeInfo={scopeInfo}
          hideOut={hideOut}
        />
      )}

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-line">
        {rows.length === 0 ? (
          <p className="p-6 text-center text-muted">
            {hosts.length === 0
              ? "Nothing loaded yet. Import a scan or run one, and its hosts show here."
              : tab === "look"
                ? "Nothing stands out: no findings, known CVEs, exposed remote access or databases, login pages, odd web ports or new hosts."
                : query
                  ? "No rows match the filter."
                  : "No rows."}
          </p>
        ) : (
          <table className="w-full min-w-[640px] border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr>
                <th className="w-8 border-b border-line px-2 py-2 text-left">
                  <input
                    type="checkbox"
                    aria-label="Select every row shown"
                    checked={allShownSelected}
                    onChange={toggleAll}
                    className="size-4"
                    style={{ accentColor: "var(--color-accent)" }}
                  />
                </th>
                {COLUMNS[tab].map((c) => {
                  const on = sort?.col === c.id;
                  return (
                    <th
                      key={c.id}
                      className="border-b border-line px-2 py-2 text-left font-medium text-muted"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSort((cur) =>
                            cur?.col === c.id
                              ? { col: c.id, dir: (cur.dir * -1) as Dir }
                              : { col: c.id, dir: c.numeric ? -1 : 1 },
                          )
                        }
                        className="inline-flex items-center gap-1 tracking-wide uppercase hover:text-fg"
                        aria-label={`Sort by ${c.label}`}
                      >
                        {c.label}
                        {on &&
                          (sort!.dir === 1 ? (
                            <ArrowUp className="size-3" />
                          ) : (
                            <ArrowDown className="size-3" />
                          ))}
                      </button>
                    </th>
                  );
                })}
                {tab === "findings" && (
                  <th className="border-b border-line px-2 py-2">
                    <span className="sr-only">Copy as Markdown</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr
                  key={r.key}
                  className={
                    "border-b border-line/60 align-top hover:bg-surface-2" +
                    (selected.has(r.key) ? " bg-surface-2" : "")
                  }
                >
                  <td className="px-2 py-1.5">
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.key}`}
                      checked={selected.has(r.key)}
                      onChange={() => toggle(r.key)}
                      className="size-4"
                      style={{ accentColor: "var(--color-accent)" }}
                    />
                  </td>
                  {COLUMNS[tab].map((c) => {
                    const cell = r.cells[c.id];
                    if (c.id === "host")
                      return (
                        <td key={c.id} className="px-2 py-1.5">
                          <button
                            type="button"
                            onClick={() => onOpen(r.host)}
                            className="text-left font-mono text-fg hover:underline"
                          >
                            {cell.text}
                          </button>
                        </td>
                      );
                    if (c.id === "severity")
                      return (
                        <td
                          key={c.id}
                          className="px-2 py-1.5 font-medium"
                          style={{ color: SEV_COLOR[cell.text] }}
                        >
                          {cell.text}
                        </td>
                      );
                    if (c.id === "why")
                      return (
                        <td key={c.id} className="px-2 py-1.5">
                          <ul className="grid gap-0.5">
                            {r.reasons!.map((x) => (
                              <li
                                key={x.rule}
                                className={x.weight >= 80 ? "text-fg" : "text-muted"}
                              >
                                {x.text}
                              </li>
                            ))}
                          </ul>
                        </td>
                      );
                    const scopeTitle =
                      c.id === "scope" && own(scopeInfo, r.host.address)?.rule
                        ? `By the rule “${own(scopeInfo, r.host.address)!.rule}”`
                        : undefined;
                    return (
                      <td
                        key={c.id}
                        title={scopeTitle}
                        className={
                          "px-2 py-1.5 " +
                          (c.numeric ? "tabular-nums " : "") +
                          (c.id === "scope" || c.id === "detail" || c.id === "where"
                            ? "text-muted"
                            : "text-fg")
                        }
                      >
                        {cell.text || "—"}
                      </td>
                    );
                  })}
                  {tab === "findings" && r.finding && (
                    <td className="px-2 py-1.5">
                      <CopyFindingMarkdown host={r.host} finding={r.finding} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {rows.length > SHOWN && (
        <p className="text-xs text-muted tabular-nums">
          Showing {SHOWN} of {rows.length} rows. Filter to narrow them down.
        </p>
      )}
    </div>
  );
}

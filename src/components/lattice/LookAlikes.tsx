/**
 * Hidden links, on the Nodes panel and in a host's details: hosts that share a certificate,
 * front page, favicon or TLS setup (lookalike.ts), and addresses that may be the real server
 * behind a CDN name. Read from the map; nothing is sent anywhere.
 */
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { LOOKS, type LookGroup, type OriginLead } from "@/lib/graph/lookalike";

const short = (id: string) => id.replace(/^(dns|ip):/, "");
const LOOK_TEXT = "text-[#7cc4ff]";

function HostButton({ id, onSelect }: { id: string; onSelect: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(id)}
      className="text-fg underline decoration-line underline-offset-2 hover:decoration-accent"
    >
      {short(id)}
    </button>
  );
}

function joinHosts(ids: string[], onSelect: (id: string) => void, max = 8) {
  const shown = ids.slice(0, max);
  return (
    <>
      {shown.map((id, i) => (
        <span key={id}>
          {i > 0 && ", "}
          <HostButton id={id} onSelect={onSelect} />
        </span>
      ))}
      {ids.length > max && ` and ${ids.length - max} more`}
    </>
  );
}

export function LookAlikes({
  groups,
  origins,
  onSelect,
}: {
  groups: LookGroup[];
  origins: OriginLead[];
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!groups.length) return null;
  const drawn = groups.filter((g) => !g.big);
  const big = groups.length - drawn.length;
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
          Look-alikes ({drawn.length})
        </span>
        <span className={origins.length ? `${LOOK_TEXT} tabular-nums` : "tabular-nums"}>
          {origins.length
            ? `${origins.length} possible real ${origins.length === 1 ? "server" : "servers"}`
            : "shared fingerprints"}
        </span>
      </button>
      {open && (
        <>
          <p className="text-pretty text-muted">
            Hosts that share a certificate, front page, favicon or TLS setup, where DNS doesn&apos;t
            already tie them together. They are drawn with a dashed blue line. An address outside a
            CDN that shares one with a name behind it may be the real server the CDN hides.
          </p>
          {origins.length > 0 && (
            <ul className="grid gap-1">
              {origins.map((o) => (
                <li
                  key={o.hostId}
                  className="rounded-lg border border-[#7cc4ff]/50 px-2.5 py-1.5 text-pretty text-muted"
                >
                  <HostButton id={o.hostId} onSelect={onSelect} /> may be the real server behind{" "}
                  {o.fronted.slice(0, 4).join(", ")}
                  {o.fronted.length > 4 ? ` and ${o.fronted.length - 4} more` : ""} ({o.cdn}): same{" "}
                  {LOOKS[o.kind].noun}.
                </li>
              ))}
            </ul>
          )}
          <ul className="grid gap-1">
            {drawn.map((g) => (
              <li
                key={`${g.kind}:${g.value}`}
                className="rounded-lg border border-line px-2.5 py-1.5 text-pretty text-muted"
              >
                <span className="text-fg">Same {LOOKS[g.kind].noun}</span> on {g.hosts.length}{" "}
                hosts: {joinHosts(g.hosts, onSelect)}
                <span className="block font-mono break-all text-[10px]">{g.value}</span>
              </li>
            ))}
          </ul>
          {big > 0 && (
            <p className="text-pretty text-muted">
              {big} more {big === 1 ? "is" : "are"} shared by over 40 hosts, most likely a default
              page or a CDN&apos;s own certificate, so {big === 1 ? "it isn't" : "they aren't"}{" "}
              drawn.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** A host's look-alikes, in its details. */
export function LookAlikePanel({
  hostId,
  shared,
  origin,
  onSelect,
}: {
  hostId: string;
  shared: { kind: keyof typeof LOOKS; others: string[] }[];
  origin?: OriginLead;
  onSelect: (id: string) => void;
}) {
  if (!shared.length && !origin) return null;
  return (
    <section className="mt-4 grid gap-1.5 text-xs" aria-label="Look-alikes">
      <h3 className="text-xs tracking-widest text-muted uppercase">Look-alikes</h3>
      {origin && (
        <p className={`text-pretty ${LOOK_TEXT}`}>
          {short(hostId)} may be the real server behind {origin.fronted.join(", ")} ({origin.cdn}):
          it has the same {LOOKS[origin.kind].noun}. Ask it for that name directly to be sure.
        </p>
      )}
      {shared.map((s) => (
        <p key={s.kind} className="text-pretty text-muted">
          Same {LOOKS[s.kind].noun} as {joinHosts(s.others, onSelect)}.
        </p>
      ))}
    </section>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Crosshair,
  ExternalLink,
  Flame,
  LocateFixed,
  Maximize,
  PanelRight,
  Pin,
  PinOff,
  Server,
  Share2,
  Snowflake,
  X,
} from "lucide-react";
import { STATUSES, STATUS_COLOR, STATUS_KEY, STATUS_LABEL, type Status } from "@/lib/graph/notes";
import { copyFor, webUrl } from "@/lib/graph/nodemenu";
import { own } from "@/lib/dict";
import { addressFromId } from "@/lib/graph/labels";
import type { ScopeMap, ScopeState } from "@/lib/graph/scope";
import type { GraphData, GraphNode } from "@/lib/graph/types";
import { geoCopies, geoWebUrl } from "@/lib/geo/menu";
import type { GeoHost } from "@/lib/geo/types";

type MenuUi = {
  item: (
    label: string,
    icon: React.ReactNode,
    run: () => void,
    opts?: { hint?: string; checked?: boolean },
  ) => React.ReactNode;
  rule: React.ReactNode;
  heading: (text: string) => React.ReactNode;
};

/** Items, rules and headings for a menu; `onClose` runs before an item's action. */
function menuUi(onClose: () => void): MenuUi {
  const item = (
    label: string,
    icon: React.ReactNode,
    run: () => void,
    opts: { hint?: string; checked?: boolean } = {},
  ) => (
    <button
      type="button"
      role={opts.checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={opts.checked}
      onClick={() => {
        onClose();
        run();
      }}
      className="flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-fg outline-none hover:bg-surface-2 focus-visible:bg-surface-2"
    >
      <span className="grid size-4 shrink-0 place-items-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {opts.checked && <Check className="size-3.5 shrink-0 text-accent" />}
      {opts.hint && <kbd className="text-[10px] text-muted">{opts.hint}</kbd>}
    </button>
  );
  const rule = <div role="separator" className="my-1 h-px bg-line" />;
  const heading = (text: string) => (
    <div className="px-2 pt-1 pb-0.5 text-[10px] tracking-widest text-muted uppercase">{text}</div>
  );

  return { item, rule, heading };
}

/**
 * A right-click menu's frame: placed at the pointer but kept on screen, its first item
 * focused; arrow keys move through it, and Escape, a click elsewhere, a scroll or a resize
 * closes it.
 */
function MenuFrame({
  x,
  y,
  label,
  onClose,
  children,
}: {
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // Keep it on screen: open up or left of the pointer when there isn't room below or right.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    setPos({
      left: Math.max(pad, x + r.width + pad > innerWidth ? x - r.width : x),
      top: Math.max(pad, y + r.height + pad > innerHeight ? innerHeight - r.height - pad : y),
    });
    el.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [x, y]);

  useEffect(() => {
    const away = (e: Event) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    };
    const close = () => onClose();
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", close, { passive: true });
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", close);
      window.removeEventListener("blur", close);
    };
  }, [onClose]);

  return (
    <div
      ref={box}
      role="menu"
      aria-label={label}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-50 grid w-60 max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-surface p-1.5 shadow-lg"
    >
      {children}
    </div>
  );
}

export type NodeMenuActions = {
  onCopy: (text: string) => void;
  onOpen: (url: string) => void;
  onDetails: () => void;
  onStatus: (status: Status | null) => void;
  /** Absent for a node that isn't a host: only hosts are marked in or out. */
  onScope?: (state: ScopeState | null) => void;
  onHold: () => void;
  onNear: () => void;
  onFit: () => void;
  onReheat: () => void;
  onFreeze: () => void;
};

/**
 * The map's own right-click menu (a long press on a touch screen), in place of the browser's.
 * On a node it copies, opens, sets a status or scope, holds it, or shows what it links to; on
 * empty space it fits, reheats or freezes the layout. Arrow keys move through it, Escape closes.
 */
export function NodeMenu({
  x,
  y,
  node,
  held,
  status,
  scope,
  frozen,
  actions,
  onClose,
}: {
  x: number;
  y: number;
  node: GraphNode | null;
  held: boolean;
  status: Status | null;
  /** The hand mark on this host, if any. */
  scope: ScopeState | null;
  frozen: boolean;
  actions: NodeMenuActions;
  onClose: () => void;
}) {
  const { item, rule, heading } = menuUi(onClose);
  let body: React.ReactNode;
  if (node) {
    const copy = copyFor(node);
    const url = webUrl(node);
    body = (
      <>
        <div className="truncate px-2 pt-1 pb-1.5 text-xs text-muted" title={node.label}>
          {node.label}
        </div>
        {item(copy.label, <Copy className="size-4" />, () => actions.onCopy(copy.text))}
        {url &&
          item("Open in a new tab", <ExternalLink className="size-4" />, () => actions.onOpen(url))}
        {item("Show details", <PanelRight className="size-4" />, actions.onDetails)}
        {item("Show it and what it links to", <Share2 className="size-4" />, actions.onNear)}
        {rule}
        {heading("Status")}
        {STATUSES.map((s) => (
          <div key={s}>
            {item(
              STATUS_LABEL[s],
              <span className="size-2 rounded-full" style={{ background: STATUS_COLOR[s] }} />,
              () => actions.onStatus(status === s ? null : s),
              { hint: STATUS_KEY[s], checked: status === s },
            )}
          </div>
        ))}
        {actions.onScope && (
          <>
            {rule}
            {heading("Scope")}
            {(["in", "out"] as const).map((s) => (
              <div key={s}>
                {item(
                  s === "in" ? "In scope" : "Out of scope",
                  null,
                  () => actions.onScope?.(scope === s ? null : s),
                  { checked: scope === s },
                )}
              </div>
            ))}
          </>
        )}
        {rule}
        {item(
          held ? "Release" : "Hold in place",
          held ? <PinOff className="size-4" /> : <Pin className="size-4" />,
          actions.onHold,
        )}
      </>
    );
  } else {
    body = (
      <>
        {item("Fit to screen", <Maximize className="size-4" />, actions.onFit, { hint: "0" })}
        {item("Reheat the layout", <Flame className="size-4" />, actions.onReheat, { hint: "R" })}
        {item(frozen ? "Unfreeze" : "Freeze", <Snowflake className="size-4" />, actions.onFreeze, {
          hint: "F",
        })}
      </>
    );
  }

  return (
    <MenuFrame
      x={x}
      y={y}
      label={node ? `Actions for ${node.label}` : "Map actions"}
      onClose={onClose}
    >
      {body}
    </MenuFrame>
  );
}

/** The menu for a right-click at `at`: finds the node, its hand scope mark, and whether it is a host. */
export function MapMenu({
  at,
  graph,
  marks,
  actions,
  ...rest
}: {
  at: { x: number; y: number; id: string | null };
  graph: Pick<GraphData, "nodes">;
  held: boolean;
  status: Status | null;
  marks: ScopeMap;
  frozen: boolean;
  actions: NodeMenuActions;
  onClose: () => void;
}) {
  const node = at.id ? (graph.nodes.find((n) => n.id === at.id) ?? null) : null;
  // The node went (a new scan, the time slider): there is nothing left to act on.
  if (at.id && !node) return null;
  const address = node ? addressFromId(node.id) : null;
  return (
    <NodeMenu
      key={`${at.x},${at.y},${at.id}`}
      x={at.x}
      y={at.y}
      node={node}
      scope={address ? (own(marks, address) ?? null) : null}
      actions={address ? actions : { ...actions, onScope: undefined }}
      {...rest}
    />
  );
}

export type GeoMenuActions = {
  onCopy: (text: string) => void;
  onOpen: (url: string) => void;
  onDetails: () => void;
  onFly: () => void;
  /** Absent for a host placed by hand (a lookup): only scanned hosts are marked in or out. */
  onScope?: (state: ScopeState | null) => void;
  /** For a CDN address: open its details at the search for the real servers. */
  onRealServers?: () => void;
  /** Empty space: show every host again. */
  onFit: () => void;
  /** Empty space: centre the radius filter where the menu was opened. */
  onRadiusHere: () => void;
  /** Empty space, with the radius filter on: turn it off. */
  onClearRadius?: () => void;
};

/**
 * The globe's and map's own right-click menu. On a host it copies, opens its web page, shows
 * its details, flies to it, marks its scope or looks for the real server behind a CDN; on
 * empty space it fits every host or centres the radius filter there.
 */
export function GeoMenu({
  x,
  y,
  host,
  scope,
  actions,
  onClose,
}: {
  x: number;
  y: number;
  host: GeoHost | null;
  scope: ScopeState | null;
  actions: GeoMenuActions;
  onClose: () => void;
}) {
  const { item, rule, heading } = menuUi(onClose);
  let body: React.ReactNode;
  if (host) {
    const url = geoWebUrl(host);
    body = (
      <>
        <div className="truncate px-2 pt-1 pb-1.5 text-xs text-muted" title={host.label}>
          {host.label}
          {host.cdn ? ` · ${host.cdn}` : ""}
        </div>
        {geoCopies(host).map((c) => (
          <div key={c.text}>
            {item(c.label, <Copy className="size-4" />, () => actions.onCopy(c.text))}
          </div>
        ))}
        {url &&
          item("Open in a new tab", <ExternalLink className="size-4" />, () => actions.onOpen(url))}
        {item("Show details", <PanelRight className="size-4" />, actions.onDetails)}
        {item("Fly to it", <Crosshair className="size-4" />, actions.onFly)}
        {actions.onRealServers &&
          item("Find the real servers", <Server className="size-4" />, actions.onRealServers)}
        {actions.onScope && (
          <>
            {rule}
            {heading("Scope")}
            {(["in", "out"] as const).map((s) => (
              <div key={s}>
                {item(
                  s === "in" ? "In scope" : "Out of scope",
                  null,
                  () => actions.onScope?.(scope === s ? null : s),
                  { checked: scope === s },
                )}
              </div>
            ))}
          </>
        )}
      </>
    );
  } else {
    body = (
      <>
        {item("Show every host", <Maximize className="size-4" />, actions.onFit)}
        {item("Centre the radius here", <LocateFixed className="size-4" />, actions.onRadiusHere)}
        {actions.onClearRadius &&
          item("Turn the radius off", <X className="size-4" />, actions.onClearRadius)}
      </>
    );
  }
  return (
    <MenuFrame
      key={`${x},${y},${host?.id ?? ""}`}
      x={x}
      y={y}
      label={host ? `Actions for ${host.label}` : "Map actions"}
      onClose={onClose}
    >
      {body}
    </MenuFrame>
  );
}

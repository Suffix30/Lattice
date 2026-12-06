import { isLookAlikeLink } from "@/lib/graph/lookalike";
import type { Kind } from "@/lib/graph/types";
import { nameFor, type Labels } from "@/lib/graph/labels";
import type { Camera, ForceSim, SimLink, SimNode } from "@/lib/graph/simulation";

export type Palette = {
  bg: string;
  fg: string;
  muted: string;
  line: string;
  accent: string;
  surface: string;
  ink: string;
};

/** "You are here": the host the scan ran from. A warm gold that stands clear of the cyan accent. */
const SELF_COLOR = "#ffce54";
/** Monitoring badges: a host that's new since the last scan, and one that changed. */
const NEW_COLOR = "#5ee6a0";
const CHANGED_COLOR = "#ffb703";
/** How strongly a node declared gone is drawn: faded, but its label still reads. */
const GHOST_EMPHASIS = 0.42;
/** A host with a known CVE from an exposure check. */
const VULN_COLOR = "#ff5a6a";
/** Hosts that share a certificate, page, favicon or TLS setup: a dashed link. */
const LOOK_COLOR = "#7cc4ff";

export const FALLBACK_PALETTE: Palette = {
  bg: "#05080c",
  fg: "#e7f4f2",
  muted: "#7f9c98",
  line: "#1a3334",
  accent: "#3ce8dc",
  surface: "#132026",
  ink: "#03141a",
};

export type DrawInput = {
  sim: ForceSim;
  cam: Camera;
  width: number;
  height: number;
  dpr: number;
  palette: Palette;
  selectedId: string | null;
  hoverId: string | null;
  matchIds: Set<string> | null;
  /** Names the person gave to hosts, shown in place of the address. */
  labels?: Labels;
  /** Hosts new since the last scan (green badge) and ones that changed (amber badge). */
  newIds?: Set<string>;
  changedIds?: Set<string>;
  /** Hosts with a known CVE from an exposure check (red badge). */
  vulnIds?: Set<string>;
  /** Names that look open to takeover: a red ring. */
  takeoverIds?: Set<string>;
  /** Addresses that may be the real server behind a CDN name: a dashed blue ring. */
  originIds?: Set<string>;
  /** Out-of-scope host nodes: dimmed, or hidden when hideOut is set. */
  outIds?: Set<string>;
  hideOut?: boolean;
  /** Time slider: nodes not seen yet (not drawn) and nodes declared gone (drawn faded, dashed). */
  hiddenIds?: Set<string>;
  ghostIds?: Set<string>;
};

type Rect = { x: number; y: number; w: number; h: number };

export function readPalette(root?: Element | null): Palette {
  const css = getComputedStyle(root ?? document.documentElement);
  const pick = (name: string, fallback: string) => {
    const v = css.getPropertyValue(name).trim();
    return v.startsWith("#") ? v : fallback;
  };
  return {
    bg: pick("--color-bg", FALLBACK_PALETTE.bg),
    fg: pick("--color-fg", FALLBACK_PALETTE.fg),
    muted: pick("--color-muted", FALLBACK_PALETTE.muted),
    line: pick("--color-line", FALLBACK_PALETTE.line),
    accent: pick("--color-accent", FALLBACK_PALETTE.accent),
    surface: pick("--color-surface-2", FALLBACK_PALETTE.surface),
    ink: pick("--color-accent-ink", FALLBACK_PALETTE.ink),
  };
}

export function drawGraph(ctx: CanvasRenderingContext2D, input: DrawInput): void {
  const { sim, cam, width, height, dpr, palette, selectedId, hoverId, matchIds, labels } = input;
  const {
    newIds,
    changedIds,
    vulnIds,
    takeoverIds,
    originIds,
    outIds,
    hideOut,
    hiddenIds,
    ghostIds,
  } = input;
  const neighborhood = neighborhoodOf(sim, selectedId);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, width, height);
  drawGrid(ctx, cam, width, height, palette.fg);

  ctx.setTransform(dpr * cam.k, 0, 0, dpr * cam.k, dpr * cam.x, dpr * cam.y);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Only what's in view (plus a margin) is drawn: a big scan can have thousands of nodes.
  const pad = 60 / cam.k;
  const vx0 = -cam.x / cam.k - pad;
  const vy0 = -cam.y / cam.k - pad;
  const vx1 = (width - cam.x) / cam.k + pad;
  const vy1 = (height - cam.y) / cam.k + pad;
  const inView = (n: SimNode) =>
    n.x + n.r > vx0 && n.x - n.r < vx1 && n.y + n.r > vy0 && n.y - n.r < vy1;
  const linkInView = (l: SimLink) =>
    Math.max(l.source.x, l.target.x) > vx0 &&
    Math.min(l.source.x, l.target.x) < vx1 &&
    Math.max(l.source.y, l.target.y) > vy0 &&
    Math.min(l.source.y, l.target.y) < vy1;
  // In a crowded graph seen from far out, labels only for what you're looking at.
  const crowded = sim.nodes.length > 400;
  const farOut = crowded && cam.k < 0.45;

  const emphasis = (id: string) => {
    if (hiddenIds?.has(id)) return 0;
    let base = nodeEmphasis(id, selectedId, hoverId, matchIds, neighborhood);
    if (ghostIds?.has(id)) base = Math.min(base, GHOST_EMPHASIS);
    if (outIds?.has(id)) return hideOut ? 0 : base * 0.22;
    return base;
  };

  for (const link of sim.links) {
    if (!linkInView(link)) continue;
    const e = Math.min(emphasis(link.source.id), emphasis(link.target.id));
    if (e < 0.05) continue;
    const hot = e > 0.72 && (selectedId != null || matchIds != null);
    const look = isLookAlikeLink(link.label);
    ctx.beginPath();
    strokeLink(ctx, link);
    ctx.strokeStyle = withAlpha(
      look ? LOOK_COLOR : hot ? palette.accent : palette.fg,
      0.1 + 0.62 * e,
    );
    ctx.lineWidth = (hot ? 1.7 : look ? 1.3 : 1) / cam.k;
    if (look) ctx.setLineDash([6 / cam.k, 4 / cam.k]);
    ctx.stroke();
    if (look) ctx.setLineDash([]);
  }

  const drawOrder = [...sim.nodes].sort((a, b) => {
    return scoreNode(a.id, selectedId, hoverId) - scoreNode(b.id, selectedId, hoverId);
  });
  for (const n of drawOrder) {
    if (!inView(n)) continue;
    const e = emphasis(n.id);
    if (e <= 0) continue;
    drawNode(
      ctx,
      n,
      cam.k,
      palette,
      e,
      n.id === selectedId,
      n.id === hoverId,
      matchIds?.has(n.id) ?? false,
    );
    if (e < 0.08) continue;
    if (ghostIds?.has(n.id)) {
      ctx.save();
      ctx.setLineDash([4 / cam.k, 3 / cam.k]);
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r + 4 / cam.k, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(palette.muted, 0.9);
      ctx.lineWidth = 1.2 / cam.k;
      ctx.stroke();
      ctx.restore();
    }
    const isNew = newIds?.has(n.id);
    if (isNew || changedIds?.has(n.id)) {
      const color = isNew ? NEW_COLOR : CHANGED_COLOR;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r + 4 / cam.k, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5 / cam.k;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(n.x - n.r * 0.72, n.y - n.r * 0.72, Math.max(2.6, 3.4 / cam.k), 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    if (originIds?.has(n.id)) {
      ctx.save();
      ctx.setLineDash([5 / cam.k, 3 / cam.k]);
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r + 7 / cam.k, 0, Math.PI * 2);
      ctx.strokeStyle = LOOK_COLOR;
      ctx.lineWidth = 1.8 / cam.k;
      ctx.stroke();
      ctx.restore();
    }
    if (takeoverIds?.has(n.id)) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r + 7 / cam.k, 0, Math.PI * 2);
      ctx.strokeStyle = VULN_COLOR;
      ctx.lineWidth = 2 / cam.k;
      ctx.stroke();
    }
    if (vulnIds?.has(n.id)) {
      ctx.beginPath();
      ctx.arc(n.x + n.r * 0.72, n.y + n.r * 0.72, Math.max(2.8, 3.6 / cam.k), 0, Math.PI * 2);
      ctx.fillStyle = VULN_COLOR;
      ctx.fill();
    }
  }

  const placed: Rect[] = [];
  const labelJobs: Array<{ score: number; draw: () => void }> = [];

  for (const n of sim.nodes) {
    if (!inView(n)) continue;
    const e = emphasis(n.id);
    const focus = n.id === selectedId || n.id === hoverId;
    if (e < 0.4 && !focus) continue;
    if (farOut && !focus && !matchIds?.has(n.id)) continue;
    const screen = 12;
    const font = `600 ${screen / cam.k}px "Outfit Variable", sans-serif`;
    ctx.font = font;
    const text = nameFor(labels, n.id) ?? n.label;
    const widthPx = ctx.measureText(text).width;
    const x = n.x - widthPx / 2;
    const y = n.y + n.r + 16 / cam.k;
    const rect = screenRect(x, y - 12 / cam.k, widthPx, 16 / cam.k, cam);
    const score = 20 + scoreNode(n.id, selectedId, hoverId) * 50 + (matchIds?.has(n.id) ? 30 : 0);
    labelJobs.push({
      score,
      draw: () => {
        if (overlaps(rect, placed) && n.id !== selectedId && n.id !== hoverId) return;
        placed.push(rect);
        paintText(ctx, text, n.x, y, font, "center", palette.fg, palette.bg, e);
      },
    });
  }

  for (const link of sim.links) {
    const e = Math.min(emphasis(link.source.id), emphasis(link.target.id));
    const focused =
      link.source.id === selectedId ||
      link.target.id === selectedId ||
      link.source.id === hoverId ||
      link.target.id === hoverId;
    const dx = link.target.x - link.source.x;
    const dy = link.target.y - link.source.y;
    const screenLen = Math.hypot(dx, dy) * cam.k;
    if (!focused && (e < 0.65 || screenLen < 72 || crowded)) continue;
    if (!linkInView(link)) continue;
    if (screenLen < 36) continue;
    labelJobs.push({
      score: (focused ? 80 : 10) + Math.min(24, screenLen / 16) + e * 8,
      draw: () => drawEdgeLabel(ctx, link, cam, palette, placed, e),
    });
  }

  labelJobs.sort((a, b) => b.score - a.score);
  for (const job of labelJobs) job.draw();
}

function strokeLink(ctx: CanvasRenderingContext2D, link: SimLink): void {
  ctx.moveTo(link.source.x, link.source.y);
  if (!link.bend) {
    ctx.lineTo(link.target.x, link.target.y);
    return;
  }
  const mid = controlPoint(link);
  ctx.quadraticCurveTo(mid.x, mid.y, link.target.x, link.target.y);
}

function controlPoint(link: SimLink): { x: number; y: number } {
  const dx = link.target.x - link.source.x;
  const dy = link.target.y - link.source.y;
  const d = Math.hypot(dx, dy) || 1;
  return {
    x: (link.source.x + link.target.x) / 2 + (-dy / d) * link.bend,
    y: (link.source.y + link.target.y) / 2 + (dx / d) * link.bend,
  };
}

function curveMid(link: SimLink): { x: number; y: number } {
  if (!link.bend) {
    return { x: (link.source.x + link.target.x) / 2, y: (link.source.y + link.target.y) / 2 };
  }
  const c = controlPoint(link);
  return {
    x: 0.25 * link.source.x + 0.5 * c.x + 0.25 * link.target.x,
    y: 0.25 * link.source.y + 0.5 * c.y + 0.25 * link.target.y,
  };
}

function drawEdgeLabel(
  ctx: CanvasRenderingContext2D,
  link: SimLink,
  cam: Camera,
  palette: Palette,
  placed: Rect[],
  emphasis: number,
): void {
  const dx = link.target.x - link.source.x;
  const dy = link.target.y - link.source.y;
  const d = Math.hypot(dx, dy) || 1;
  const mid = curveMid(link);
  const ox = (-dy / d) * (11 / cam.k);
  const oy = (dx / d) * (11 / cam.k);
  const font = `500 ${10.5 / cam.k}px "Outfit Variable", sans-serif`;
  ctx.font = font;
  const tw = ctx.measureText(link.label).width;
  const x = mid.x + ox;
  const y = mid.y + oy;
  const rect = screenRect(x - tw / 2, y - 8 / cam.k, tw, 12 / cam.k, cam);
  if (overlaps(rect, placed)) return;
  placed.push(inflate(rect, 3));
  paintText(
    ctx,
    link.label,
    x,
    y,
    font,
    "center",
    palette.muted,
    palette.bg,
    Math.max(0.55, emphasis),
  );
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  n: SimNode,
  k: number,
  palette: Palette,
  emphasis: number,
  selected: boolean,
  hover: boolean,
  matched: boolean,
): void {
  const isSelf = n.tags.includes("self");
  ctx.save();
  ctx.globalAlpha = emphasis;
  trace(ctx, n);
  const shape = shapeOf(n.kind);
  const fill = fillOf(n.kind);
  if (fill === "accent") {
    ctx.fillStyle = palette.accent;
    ctx.fill();
  } else if (fill === "outline") {
    ctx.fillStyle = withAlpha(palette.bg, 0.92);
    ctx.fill();
    ctx.strokeStyle = palette.fg;
    ctx.lineWidth = 1.4 / k;
    ctx.stroke();
  } else {
    ctx.fillStyle = isSelf ? SELF_COLOR : palette.fg;
    ctx.fill();
  }

  if (shape === "circle" && fill === "bone") {
    ctx.beginPath();
    ctx.arc(n.x, n.y, Math.max(2.2, n.r * 0.28), 0, Math.PI * 2);
    ctx.fillStyle = palette.bg;
    ctx.fill();
  } else if (fill === "accent") {
    const mark = n.kind === "finding" ? "!" : n.kind === "mail" ? "@" : n.label.slice(0, 1);
    ctx.fillStyle = palette.ink;
    ctx.font = `600 ${n.r * 0.9}px "Outfit Variable", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(mark, n.x, n.y + n.r * 0.04);
  } else if (shape === "diamond") {
    ctx.beginPath();
    ctx.arc(n.x, n.y, Math.max(1.6, n.r * 0.16), 0, Math.PI * 2);
    ctx.fillStyle = palette.fg;
    ctx.fill();
  } else {
    ctx.fillStyle = palette.bg;
    const w = n.r * 0.7;
    ctx.fillRect(n.x - w / 2, n.y - n.r * 0.28, w, Math.max(1.2, 1.4 / k));
    ctx.fillRect(n.x - w / 2, n.y + n.r * 0.12, w * 0.62, Math.max(1.2, 1.4 / k));
  }
  ctx.restore();

  if (selected || hover || matched) {
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r + (selected ? 7 : 5) / k, 0, Math.PI * 2);
    ctx.strokeStyle = selected || matched ? palette.accent : withAlpha(palette.fg, 0.7);
    ctx.lineWidth = (selected ? 2 : 1.25) / k;
    ctx.stroke();
  }

  if (n.held) {
    ctx.beginPath();
    ctx.arc(n.x + n.r * 0.72, n.y - n.r * 0.72, Math.max(2.4, 3.2 / k), 0, Math.PI * 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();
  }

  // "You are here" — always drawn full-strength so the scan's own host is never lost.
  if (isSelf) {
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r + 5 / k, 0, Math.PI * 2);
    ctx.strokeStyle = SELF_COLOR;
    ctx.lineWidth = 1.8 / k;
    ctx.stroke();
    const font = `600 ${9.5 / k}px "Outfit Variable", sans-serif`;
    paintText(
      ctx,
      "you are here",
      n.x,
      n.y - n.r - 9 / k,
      font,
      "center",
      SELF_COLOR,
      palette.bg,
      1,
    );
  }
}

function trace(ctx: CanvasRenderingContext2D, n: SimNode): void {
  ctx.beginPath();
  const shape = shapeOf(n.kind);
  if (shape === "diamond") {
    ctx.moveTo(n.x, n.y - n.r);
    ctx.lineTo(n.x + n.r, n.y);
    ctx.lineTo(n.x, n.y + n.r);
    ctx.lineTo(n.x - n.r, n.y);
    ctx.closePath();
    return;
  }
  if (shape === "rect") {
    const w = n.r * 1.85;
    const h = n.r * 1.55;
    roundRect(ctx, n.x - w / 2, n.y - h / 2, w, h, n.r * 0.28);
    return;
  }
  ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
}

function shapeOf(kind: Kind): "circle" | "diamond" | "rect" {
  if (kind === "port" || kind === "tech") return "diamond";
  if (kind === "web" || kind === "net") return "rect";
  return "circle";
}

function fillOf(kind: Kind): "accent" | "outline" | "bone" {
  if (kind === "finding" || kind === "mail") return "accent";
  if (kind === "port" || kind === "tech") return "outline";
  return "bone";
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.roundRect(x, y, w, h, rad);
}

function paintText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string,
  align: CanvasTextAlign,
  fill: string,
  halo: string,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  const size = Number.parseFloat(font.match(/([\d.]+)px/)?.[1] ?? "") || 12;
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  ctx.lineWidth = size * 0.28;
  ctx.strokeStyle = halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  width: number,
  height: number,
  line: string,
): void {
  const gap = 28;
  const ox = ((cam.x % gap) + gap) % gap;
  const oy = ((cam.y % gap) + gap) % gap;
  ctx.fillStyle = withAlpha(line, 0.16);
  for (let x = ox; x < width; x += gap) {
    for (let y = oy; y < height; y += gap) {
      ctx.fillRect(x, y, 1.25, 1.25);
    }
  }
}

function neighborhoodOf(sim: ForceSim, id: string | null): Set<string> | null {
  if (!id) return null;
  const set = new Set<string>([id]);
  for (const l of sim.links) {
    if (l.source.id === id) set.add(l.target.id);
    if (l.target.id === id) set.add(l.source.id);
  }
  return set;
}

function nodeEmphasis(
  id: string,
  selectedId: string | null,
  hoverId: string | null,
  matchIds: Set<string> | null,
  neighborhood: Set<string> | null,
): number {
  if (id === selectedId || id === hoverId) return 1;
  const miss = matchIds != null && !matchIds.has(id);
  const outside = neighborhood != null && !neighborhood.has(id);
  if (outside && miss) return 0.08;
  if (outside) return 0.14;
  if (miss) return neighborhood ? 0.82 : 0.12;
  return 1;
}

function scoreNode(id: string, selectedId: string | null, hoverId: string | null): number {
  if (id === selectedId) return 3;
  if (id === hoverId) return 2;
  return 0;
}

function screenRect(x: number, y: number, w: number, h: number, cam: Camera): Rect {
  return { x: x * cam.k + cam.x, y: y * cam.k + cam.y, w: w * cam.k, h: h * cam.k };
}

function overlaps(a: Rect, boxes: Rect[]): boolean {
  for (const b of boxes) {
    if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) return true;
  }
  return false;
}

function inflate(r: Rect, p: number): Rect {
  return { x: r.x - p, y: r.y - p, w: r.w + p * 2, h: r.h + p * 2 };
}

export function kindLabel(kind: Kind): string {
  switch (kind) {
    case "host":
      return "Host";
    case "port":
      return "Port";
    case "web":
      return "Web";
    case "tech":
      return "Tech";
    case "finding":
      return "Finding";
    case "mail":
      return "Mail";
    case "net":
      return "Range";
  }
}

export function withAlpha(hex: string, a: number): string {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  const n = Number.parseInt(full, 16);
  if (!Number.isFinite(n) || full.length !== 6) return hex;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

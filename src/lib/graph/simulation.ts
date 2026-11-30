import type { GraphData, GraphNode, Kind } from "@/lib/graph/types";

export type SimNode = GraphNode & {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Pinned coordinate. Set while dragging or when the user holds the node. */
  fx: number | null;
  fy: number | null;
  held: boolean;
  r: number;
};

export type SimLink = {
  id: string;
  source: SimNode;
  target: SimNode;
  label: string;
  rest: number;
  /** Perpendicular offset so parallel links don't draw on top of each other. */
  bend: number;
};

export type Camera = { x: number; y: number; k: number };

/** Live layout forces, in the same spirit as Obsidian's graph sliders. */
export type Forces = {
  /** How hard nodes push away from each other. */
  repel: number;
  /** How hard a link pulls its ends toward the link distance. */
  link: number;
  /** Multiplier on each link's preferred length. */
  distance: number;
  /** How hard the whole graph stays near the middle. */
  center: number;
};

export const DEFAULT_FORCES: Forces = {
  repel: 1.55,
  link: 0.5,
  distance: 1.6,
  center: 0.28,
};

const BASE_REPEL = 24000;
const BASE_SPRING = 0.08;
const BASE_CENTER = 0.02;
const DAMP = 0.62;
const MAX_SPEED = 28;

const BASE_R: Record<Kind, number> = {
  host: 14,
  port: 12,
  web: 15,
  tech: 12,
  finding: 14,
  mail: 12,
  net: 16,
};

/** Preferred link length. Ports, tech and findings sit close to what they belong to. */
function restFor(label: string): number {
  if (label === "open" || label === "runs" || label === "banner" || label === "flags") return 96;
  if (label === "resolves" || label === "reverse-dns") return 108;
  return 124;
}

export class ForceSim {
  nodes: SimNode[];
  links: SimLink[];
  byId = new Map<string, SimNode>();
  alpha = 0;
  frozen = false;
  dragging = false;
  forces: Forces = { ...DEFAULT_FORCES };

  constructor(data: GraphData) {
    const degree = new Map<string, number>();
    for (const l of data.links) {
      degree.set(l.source, (degree.get(l.source) ?? 0) + 1);
      degree.set(l.target, (degree.get(l.target) ?? 0) + 1);
    }

    const zones: string[] = [];
    for (const n of data.nodes) if (!zones.includes(n.zone)) zones.push(n.zone);
    const inZone = new Map<string, number>();

    this.nodes = data.nodes.map((n, i) => {
      const z = zones.indexOf(n.zone);
      const idx = inZone.get(n.zone) ?? 0;
      inZone.set(n.zone, idx + 1);
      const span = (Math.PI * 2) / zones.length;
      const count = data.nodes.filter((o) => o.zone === n.zone).length;
      const ang = z * span + ((idx + 0.5) / count) * span * 0.82 - Math.PI / 2;
      const rad = 210 + (idx % 4) * 42;
      const jitter = ((i * 17) % 11) - 5;
      const deg = degree.get(n.id) ?? 0;
      const node: SimNode = {
        ...n,
        x: Math.cos(ang) * rad + jitter,
        y: Math.sin(ang) * rad + jitter * 0.6,
        vx: 0,
        vy: 0,
        fx: null,
        fy: null,
        held: false,
        r: BASE_R[n.kind] + Math.min(8, deg * 0.7),
      };
      this.byId.set(n.id, node);
      return node;
    });

    this.links = data.links.map((l, i) => {
      const source = this.byId.get(l.source);
      const target = this.byId.get(l.target);
      if (!source || !target) {
        throw new Error(`Unknown endpoint on link ${l.source} → ${l.target}`);
      }
      return {
        id: `${l.source}>${l.target}:${l.label}:${i}`,
        source,
        target,
        label: l.label,
        rest: Math.max(restFor(l.label), source.r + target.r + 72),
        bend: 0,
      };
    });
    fanLinks(this.links);
  }

  /** Swap in a new dataset and settle it. Callers keep this same instance. */
  replace(data: GraphData): void {
    const next = new ForceSim(data);
    next.forces = { ...this.forces };
    next.settle(360);
    this.nodes = next.nodes;
    this.links = next.links;
    this.byId = next.byId;
    this.alpha = 0;
    this.frozen = false;
    this.dragging = false;
  }

  setForces(next: Forces): void {
    this.forces = next;
    if (!this.frozen) this.alpha = Math.max(this.alpha, 0.7);
  }

  tick(settleStep = false): boolean {
    if (this.frozen) return false;
    if (!settleStep && this.alpha < 0.0015 && !this.dragging) {
      this.alpha = 0;
      return false;
    }
    this.apply();
    if (!settleStep) {
      const target = this.dragging ? 0.34 : 0;
      this.alpha += (target - this.alpha) * 0.04;
    }
    return true;
  }

  settle(steps = 360): void {
    const wasFrozen = this.frozen;
    this.frozen = false;
    this.dragging = false;
    for (let i = 0; i < steps; i++) {
      this.alpha = Math.max(
        0,
        i < steps * 0.72
          ? 1 - (i / (steps * 0.72)) * 0.75
          : 0.18 * (1 - (i - steps * 0.72) / (steps * 0.28)),
      );
      this.tick(true);
    }
    this.alpha = 0;
    this.frozen = wasFrozen;
    for (let pass = 0; pass < 24; pass++) unstick(this.nodes, this.clearance());
    for (const n of this.nodes) {
      n.vx = 0;
      n.vy = 0;
    }
  }

  reheat(): void {
    this.frozen = false;
    this.alpha = 1;
    for (const n of this.nodes) {
      if (n.fx != null) continue;
      n.vx += (hash(n.id) - 0.5) * 14;
      n.vy += (hash(n.id + "y") - 0.5) * 14;
    }
  }

  freeze(): void {
    this.frozen = true;
    this.dragging = false;
    this.alpha = 0;
    for (const n of this.nodes) {
      n.vx = 0;
      n.vy = 0;
      if (!n.held) {
        n.fx = null;
        n.fy = null;
      }
    }
  }

  toggleHold(id: string): boolean {
    const n = this.byId.get(id);
    if (!n) return false;
    n.held = !n.held;
    if (n.held) {
      n.fx = n.x;
      n.fy = n.y;
      n.vx = 0;
      n.vy = 0;
    } else if (!this.dragging) {
      n.fx = null;
      n.fy = null;
    }
    return n.held;
  }

  private clearance(): number {
    return 42 + this.forces.distance * 14;
  }

  private apply(): void {
    const alpha = this.alpha;
    const nodes = this.nodes;
    const repel = BASE_REPEL * this.forces.repel;
    const spring = BASE_SPRING * this.forces.link;
    const center = BASE_CENTER * this.forces.center;
    const clearance = this.clearance();

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 8) {
          d2 = 8;
          dx = 3;
          dy = 0.4;
        }
        const d = Math.sqrt(d2);
        const mag = (repel * alpha) / d2;
        const ux = dx / d;
        const uy = dy / d;
        push(a, ux * mag, uy * mag);
        push(b, -ux * mag, -uy * mag);

        const min = a.r + b.r + clearance;
        if (d < min) {
          const pushAmt = ((min - d) / d) * 0.85;
          push(a, dx * pushAmt, dy * pushAmt);
          push(b, -dx * pushAmt, -dy * pushAmt);
        }
      }
    }

    for (const l of this.links) {
      const dx = l.target.x - l.source.x;
      const dy = l.target.y - l.source.y;
      const d = Math.hypot(dx, dy) || 1;
      const rest = l.rest * this.forces.distance;
      const f = ((d - rest) / d) * spring * alpha;
      push(l.source, dx * f, dy * f);
      push(l.target, -dx * f, -dy * f);
    }

    for (const n of nodes) {
      push(n, -n.x * center * alpha, -n.y * center * alpha);
    }

    for (const n of nodes) {
      if (n.fx != null && n.fy != null) {
        n.x = n.fx;
        n.y = n.fy;
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      n.vx *= DAMP;
      n.vy *= DAMP;
      const sp = Math.hypot(n.vx, n.vy);
      if (sp > MAX_SPEED) {
        n.vx = (n.vx / sp) * MAX_SPEED;
        n.vy = (n.vy / sp) * MAX_SPEED;
      }
      n.x += n.vx;
      n.y += n.vy;
    }

    for (let pass = 0; pass < 4; pass++) unstick(nodes, clearance);
  }
}

function push(n: SimNode, fx: number, fy: number): void {
  if (n.fx != null) return;
  n.vx += fx;
  n.vy += fy;
}

/** Slide overlapping nodes apart. Pinned nodes stay where the user put them. */
function unstick(nodes: SimNode[], gap: number): boolean {
  let moved = false;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let d = Math.hypot(dx, dy);
      const min = a.r + b.r + gap;
      if (d >= min) continue;
      const aPin = a.fx != null;
      const bPin = b.fx != null;
      if (aPin && bPin) continue;
      if (d < 0.01) {
        dx = 1;
        dy = 0;
        d = 1;
      }
      const overlap = min - d;
      const ux = dx / d;
      const uy = dy / d;
      if (aPin) {
        b.x -= ux * overlap;
        b.y -= uy * overlap;
      } else if (bPin) {
        a.x += ux * overlap;
        a.y += uy * overlap;
      } else {
        a.x += ux * overlap * 0.5;
        a.y += uy * overlap * 0.5;
        b.x -= ux * overlap * 0.5;
        b.y -= uy * overlap * 0.5;
      }
      a.vx = 0;
      a.vy = 0;
      b.vx = 0;
      b.vy = 0;
      moved = true;
    }
  }
  return moved;
}

function fanLinks(links: SimLink[]): void {
  const groups = new Map<string, SimLink[]>();
  for (const link of links) {
    const a = link.source.id;
    const b = link.target.id;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const list = groups.get(key) ?? [];
    list.push(link);
    groups.set(key, list);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.forEach((link, index) => {
      link.bend = (index - (list.length - 1) / 2) * 42;
    });
  }
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

export function hitTest(
  sim: ForceSim,
  x: number,
  y: number,
  k: number,
  priority: Array<string | null>,
): SimNode | null {
  const slop = 10 / k;
  const ranked = [...sim.nodes].sort((a, b) => rank(priority, a.id) - rank(priority, b.id));
  for (let i = ranked.length - 1; i >= 0; i--) {
    const n = ranked[i];
    if (Math.hypot(n.x - x, n.y - y) <= n.r + slop) return n;
  }
  return null;
}

function rank(priority: Array<string | null>, id: string): number {
  const idx = priority.indexOf(id);
  return idx === -1 ? 0 : idx + 1;
}

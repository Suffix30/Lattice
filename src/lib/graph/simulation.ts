import { isLookAlikeLink } from "@/lib/graph/lookalike";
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

/** Up to this many nodes, every pair is computed exactly; above it, Barnes–Hut and a grid. */
const EXACT_LIMIT = 400;
/** Barnes–Hut accuracy: a cell this small relative to its distance counts as one body. */
const THETA = 1.1;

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
  // Hosts that only share a fingerprint sit near each other, not on top of each other.
  if (isLookAlikeLink(label)) return 170;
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
    const zoneSize = new Map<string, number>();
    for (const n of data.nodes) {
      if (!zoneSize.has(n.zone)) zones.push(n.zone);
      zoneSize.set(n.zone, (zoneSize.get(n.zone) ?? 0) + 1);
    }
    const inZone = new Map<string, number>();

    this.nodes = data.nodes.map((n, i) => {
      const z = zones.indexOf(n.zone);
      const idx = inZone.get(n.zone) ?? 0;
      inZone.set(n.zone, idx + 1);
      const span = (Math.PI * 2) / zones.length;
      const count = zoneSize.get(n.zone) ?? 1;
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
    if (this.nodes.length > EXACT_LIMIT) seedClusters(this.nodes, this.links);
  }

  /** Swap in a new dataset and settle it. Callers keep this same instance. */
  replace(data: GraphData): void {
    const next = new ForceSim(data);
    next.forces = { ...this.forces };
    // A big graph settles roughly before it shows, then finishes cooling on screen, so
    // opening it doesn't freeze the page for seconds.
    const big = data.nodes.length > EXACT_LIMIT;
    const steps = big ? Math.round(60 * Math.min(1, 3000 / data.nodes.length)) : 360;
    next.settle(steps, big ? 0.35 : 1);
    this.nodes = next.nodes;
    this.links = next.links;
    this.byId = next.byId;
    this.alpha = big ? 0.15 : 0;
    this.frozen = false;
    this.dragging = false;
  }

  /**
   * Update to a newer version of the same dataset, as a scan that is still running grows.
   * Nodes already drawn keep their place and anything the user held; new nodes start next
   * to what they link to and settle in around the others, which hardly move.
   */
  merge(data: GraphData): { added: number; removed: number } {
    const degree = new Map<string, number>();
    for (const l of data.links) {
      degree.set(l.source, (degree.get(l.source) ?? 0) + 1);
      degree.set(l.target, (degree.get(l.target) ?? 0) + 1);
    }
    const prev = this.byId;
    const byId = new Map<string, SimNode>();
    const fresh: SimNode[] = [];
    const nodes = data.nodes.map((n) => {
      const r = BASE_R[n.kind] + Math.min(8, (degree.get(n.id) ?? 0) * 0.7);
      const old = prev.get(n.id);
      const node: SimNode = old
        ? Object.assign(old, n, { r })
        : { ...n, x: 0, y: 0, vx: 0, vy: 0, fx: null, fy: null, held: false, r };
      if (!old) fresh.push(node);
      byId.set(n.id, node);
      return node;
    });
    const removed = this.nodes.length - (nodes.length - fresh.length);
    const isFresh = new Set(fresh);
    const big = nodes.length > EXACT_LIMIT;

    // Place each new node beside a neighbour that already has a place, working outward
    // so a chain of new nodes (host → port → tech) unrolls from the existing graph.
    const placed = new Set(nodes.filter((n) => !isFresh.has(n)).map((n) => n.id));
    const neighbours = new Map<string, string[]>();
    const link = (a: string, b: string) => {
      const list = neighbours.get(a);
      if (list) list.push(b);
      else neighbours.set(a, [b]);
    };
    for (const l of data.links) {
      link(l.source, l.target);
      link(l.target, l.source);
    }
    let outer = 0;
    for (const n of nodes) if (placed.has(n.id)) outer = Math.max(outer, Math.hypot(n.x, n.y));
    // The next free sunflower spot around each anchor, for big graphs.
    const slots = new Map<string, number>();
    let pending = fresh;
    while (pending.length) {
      const left: SimNode[] = [];
      for (const n of pending) {
        const anchor = (neighbours.get(n.id) ?? []).find((id) => placed.has(id));
        if (!anchor) {
          left.push(n);
          continue;
        }
        const a = byId.get(anchor)!;
        if (big) {
          // Out at the rim of the anchor's cluster, where there is room.
          const slot =
            slots.get(anchor) ??
            (neighbours.get(anchor) ?? []).filter((id) => placed.has(id)).length;
          slots.set(anchor, slot + 1);
          const spot = sunflower(slot);
          n.x = a.x + spot.x;
          n.y = a.y + spot.y;
        } else {
          const ang = hash(n.id) * Math.PI * 2;
          const dist = a.r + n.r + 70 + hash(`${n.id}d`) * 30;
          n.x = a.x + Math.cos(ang) * dist;
          n.y = a.y + Math.sin(ang) * dist;
        }
        placed.add(n.id);
      }
      if (left.length === pending.length) {
        // Nothing to hang these on yet: start them just outside the graph.
        for (const n of left) {
          const ang = hash(n.id) * Math.PI * 2;
          const rad = outer + 90 + hash(`${n.id}r`) * 60;
          n.x = Math.cos(ang) * rad;
          n.y = Math.sin(ang) * rad;
          placed.add(n.id);
        }
        break;
      }
      pending = left;
    }

    this.nodes = nodes;
    this.byId = byId;
    this.links = data.links.flatMap((l, i) => {
      const source = byId.get(l.source);
      const target = byId.get(l.target);
      if (!source || !target) return [];
      return [
        {
          id: `${l.source}>${l.target}:${l.label}:${i}`,
          source,
          target,
          label: l.label,
          rest: Math.max(restFor(l.label), source.r + target.r + 72),
          bend: 0,
        },
      ];
    });
    fanLinks(this.links);

    if (fresh.length) {
      // Settle the newcomers with everything else pinned where it is, then let the whole
      // graph relax only a little.
      const pinned = this.nodes.filter((n) => !isFresh.has(n) && n.fx == null);
      for (const n of pinned) {
        n.fx = n.x;
        n.fy = n.y;
      }
      const wasFrozen = this.frozen;
      const wasDragging = this.dragging;
      this.frozen = false;
      const steps = big ? 30 : 90;
      for (let i = 0; i < steps; i++) {
        this.alpha = 0.6 * (1 - i / steps) + 0.05;
        this.tick(true);
      }
      for (const n of pinned) {
        n.fx = null;
        n.fy = null;
      }
      for (const n of fresh) {
        n.vx = 0;
        n.vy = 0;
      }
      this.frozen = wasFrozen;
      this.dragging = wasDragging;
      // A big graph that grows every couple of seconds shouldn't churn the whole time.
      this.alpha = wasFrozen ? 0 : big ? 0.05 : 0.12;
    } else if (removed > 0 && !this.frozen) {
      this.alpha = Math.max(this.alpha, 0.08);
    }
    return { added: fresh.length, removed };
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

  /** `heat` scales the whole cooling schedule: a seeded layout needs less shaking. */
  settle(steps = 360, heat = 1): void {
    const wasFrozen = this.frozen;
    this.frozen = false;
    this.dragging = false;
    for (let i = 0; i < steps; i++) {
      this.alpha =
        heat *
        Math.max(
          0,
          i < steps * 0.72
            ? 1 - (i / (steps * 0.72)) * 0.75
            : 0.18 * (1 - (i - steps * 0.72) / (steps * 0.28)),
        );
      this.tick(true);
    }
    this.alpha = 0;
    this.frozen = wasFrozen;
    const passes = this.nodes.length > EXACT_LIMIT ? 8 : 24;
    for (let pass = 0; pass < passes; pass++) unstick(this.nodes, this.clearance());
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

    const big = nodes.length > EXACT_LIMIT;
    if (big) {
      // Far-off nodes push as one body (Barnes–Hut); only close pairs need the overlap push.
      const tree = buildTree(nodes);
      for (const a of nodes) if (a.fx == null) repelFrom(tree, a, repel * alpha);
      closePairs(nodes, cellSize(nodes, clearance), (a, b, dx, dy, d) => {
        const min = a.r + b.r + clearance;
        if (d >= min) return;
        const pushAmt = ((min - d) / d) * 0.85;
        push(a, dx * pushAmt, dy * pushAmt);
        push(b, -dx * pushAmt, -dy * pushAmt);
      });
    } else {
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

    for (let pass = 0; pass < (big ? 1 : 4); pass++) unstick(nodes, clearance);
  }
}

function push(n: SimNode, fx: number, fy: number): void {
  if (n.fx != null) return;
  n.vx += fx;
  n.vy += fy;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** Room per node in a seeded cluster: about the gap the layout keeps between nodes. */
const SEED_SPACING = 52;

/** The i-th spot of a sunflower around a centre: even spacing, the rim grows as it fills. */
function sunflower(i: number): { x: number; y: number } {
  const rad = 110 + SEED_SPACING * Math.sqrt(i);
  return { x: Math.cos(i * GOLDEN) * rad, y: Math.sin(i * GOLDEN) * rad };
}

/**
 * Starting positions for a big graph: each connected group gets its own patch of the
 * plane, and inside it every node sits in a sunflower around the neighbour that reached
 * it first, biggest hubs first. The forces then only tidy up, instead of untangling
 * thousands of nodes dropped in one heap.
 */
function seedClusters(nodes: SimNode[], links: SimLink[]): void {
  const adj = new Map<SimNode, SimNode[]>();
  for (const n of nodes) adj.set(n, []);
  for (const l of links) {
    adj.get(l.source)!.push(l.target);
    adj.get(l.target)!.push(l.source);
  }
  const byDegree = [...nodes].sort((a, b) => adj.get(b)!.length - adj.get(a)!.length);
  const seen = new Set<SimNode>();
  const groups: SimNode[][] = [];
  for (const root of byDegree) {
    if (seen.has(root)) continue;
    // Breadth first from the biggest hub; each node is laid out around its parent.
    const order: SimNode[] = [root];
    seen.add(root);
    root.x = 0;
    root.y = 0;
    for (let i = 0; i < order.length; i++) {
      const u = order[i];
      let slot = 0;
      for (const v of adj.get(u)!) {
        if (seen.has(v)) continue;
        seen.add(v);
        const spot = sunflower(slot++);
        v.x = u.x + spot.x;
        v.y = u.y + spot.y;
        order.push(v);
      }
    }
    groups.push(order);
  }

  groups.sort((a, b) => b.length - a.length);
  // Pack the groups, largest first, along one spiral out from the middle: each group takes
  // the first spot past the last one that clears every group already placed.
  const placed: Array<{ x: number; y: number; r: number }> = [];
  let step = 0;
  for (const group of groups) {
    let r = 0;
    for (const n of group) r = Math.max(r, Math.hypot(n.x, n.y));
    r += 120;
    let x = 0;
    let y = 0;
    for (; placed.length; step++) {
      const rad = 90 * Math.sqrt(step);
      x = Math.cos(step * GOLDEN) * rad;
      y = Math.sin(step * GOLDEN) * rad;
      if (placed.every((p) => Math.hypot(p.x - x, p.y - y) > p.r + r)) break;
    }
    placed.push({ x, y, r });
    for (const n of group) {
      n.x += x;
      n.y += y;
    }
  }
}

/** Slide overlapping nodes apart. Pinned nodes stay where the user put them. */
function unstick(nodes: SimNode[], gap: number): boolean {
  let moved = false;
  const fix = (a: SimNode, b: SimNode) => {
    let dx = a.x - b.x;
    let dy = a.y - b.y;
    let d = Math.hypot(dx, dy);
    const min = a.r + b.r + gap;
    if (d >= min) return;
    const aPin = a.fx != null;
    const bPin = b.fx != null;
    if (aPin && bPin) return;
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
  };
  if (nodes.length > EXACT_LIMIT) {
    closePairs(nodes, cellSize(nodes, gap), (a, b) => fix(a, b));
    return moved;
  }
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) fix(nodes[i], nodes[j]);
  }
  return moved;
}

/** Grid cells big enough that any two nodes closer than their clearance share or touch one. */
function cellSize(nodes: SimNode[], gap: number): number {
  let maxR = 0;
  for (const n of nodes) maxR = Math.max(maxR, n.r);
  return maxR * 2 + gap;
}

/**
 * Call `fn` once for every pair of nodes in the same or a neighbouring grid cell, with the
 * offset from b to a. Pairs further apart than one cell are skipped.
 */
function closePairs(
  nodes: SimNode[],
  size: number,
  fn: (a: SimNode, b: SimNode, dx: number, dy: number, d: number) => void,
): void {
  // Cells keyed by a number, not a string: this runs a few times per frame.
  const grid = new Map<number, SimNode[]>();
  const keyOf = (ix: number, iy: number) => (ix + 32768) * 65536 + (iy + 32768);
  for (const n of nodes) {
    const key = keyOf(Math.floor(n.x / size), Math.floor(n.y / size));
    const cell = grid.get(key);
    if (cell) cell.push(n);
    else grid.set(key, [n]);
  }
  const size2 = size * size;
  for (const [key, cell] of grid) {
    const cx = Math.floor(key / 65536) - 32768;
    const cy = (key % 65536) - 32768;
    for (let h = -1; h < HALF_NEIGHBOURS.length; h++) {
      // h = -1 is the cell itself; then half the neighbours, so each pair is visited once.
      const other =
        h < 0 ? cell : grid.get(keyOf(cx + HALF_NEIGHBOURS[h][0], cy + HALF_NEIGHBOURS[h][1]));
      if (!other) continue;
      for (let i = 0; i < cell.length; i++) {
        const a = cell[i];
        for (let j = h < 0 ? i + 1 : 0; j < other.length; j++) {
          const b = other[j];
          if (a.fx != null && b.fx != null) continue;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= size2) continue;
          fn(a, b, dx, dy, Math.sqrt(d2) || 0.01);
        }
      }
    }
  }
}

const HALF_NEIGHBOURS: Array<[number, number]> = [
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

type QuadCell = {
  x: number;
  y: number;
  size: number;
  /** Centre of mass and how many nodes are inside. */
  cx: number;
  cy: number;
  mass: number;
  /** A leaf holds its nodes (usually one); an inner cell holds four quadrants. */
  nodes: SimNode[] | null;
  kids: Array<QuadCell | null> | null;
};

function buildTree(nodes: SimNode[]): QuadCell {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x);
    maxY = Math.max(maxY, n.y);
  }
  const size = Math.max(maxX - minX, maxY - minY, 1) + 1;
  const root = newCell(minX, minY, size);
  for (const n of nodes) insert(root, n, 0);
  finish(root);
  return root;
}

function newCell(x: number, y: number, size: number): QuadCell {
  return { x, y, size, cx: 0, cy: 0, mass: 0, nodes: [], kids: null };
}

function insert(cell: QuadCell, n: SimNode, depth: number): void {
  if (cell.nodes) {
    // Nodes on (almost) the same spot share a leaf instead of splitting forever.
    if (cell.nodes.length === 0 || depth > 24) {
      cell.nodes.push(n);
      return;
    }
    const held = cell.nodes;
    cell.nodes = null;
    cell.kids = [null, null, null, null];
    for (const m of held) insertKid(cell, m, depth);
  }
  insertKid(cell, n, depth);
}

function insertKid(cell: QuadCell, n: SimNode, depth: number): void {
  const half = cell.size / 2;
  const right = n.x >= cell.x + half ? 1 : 0;
  const down = n.y >= cell.y + half ? 1 : 0;
  const i = right + down * 2;
  const kids = cell.kids!;
  let kid = kids[i];
  if (!kid) {
    kid = newCell(cell.x + right * half, cell.y + down * half, half);
    kids[i] = kid;
  }
  insert(kid, n, depth + 1);
}

function finish(cell: QuadCell): void {
  if (cell.nodes) {
    for (const n of cell.nodes) {
      cell.cx += n.x;
      cell.cy += n.y;
    }
    cell.mass = cell.nodes.length;
  } else {
    for (const kid of cell.kids!) {
      if (!kid) continue;
      finish(kid);
      cell.cx += kid.cx * kid.mass;
      cell.cy += kid.cy * kid.mass;
      cell.mass += kid.mass;
    }
  }
  if (cell.mass) {
    cell.cx /= cell.mass;
    cell.cy /= cell.mass;
  }
}

/** The same 1/d push every other node gives `a` in the exact loop, far cells taken whole. */
function repelFrom(cell: QuadCell, a: SimNode, strength: number): void {
  if (!cell.mass) return;
  if (cell.nodes) {
    for (const b of cell.nodes) {
      if (b === a) continue;
      repelOne(a, a.x - b.x, a.y - b.y, strength);
    }
    return;
  }
  const dx = a.x - cell.cx;
  const dy = a.y - cell.cy;
  const d2 = dx * dx + dy * dy;
  if (cell.size * cell.size < THETA * THETA * d2) {
    repelOne(a, dx, dy, strength * cell.mass);
    return;
  }
  for (const kid of cell.kids!) if (kid) repelFrom(kid, a, strength);
}

function repelOne(a: SimNode, dx: number, dy: number, strength: number): void {
  let d2 = dx * dx + dy * dy;
  if (d2 < 8) {
    d2 = 8;
    dx = 3;
    dy = 0.4;
  }
  const d = Math.sqrt(d2);
  const mag = strength / d2;
  push(a, (dx / d) * mag, (dy / d) * mag);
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
  /** Nodes that are not on show (the time slider's unseen ones) and so can't be hit. */
  skip?: Set<string>,
): SimNode | null {
  const slop = 10 / k;
  // The topmost hit: the highest-priority node, else the one drawn last. One pass, no sort,
  // since this runs on every pointer move over graphs of thousands of nodes.
  let best: SimNode | null = null;
  let bestRank = -1;
  for (const n of sim.nodes) {
    if (Math.hypot(n.x - x, n.y - y) > n.r + slop) continue;
    if (skip?.has(n.id)) continue;
    const r = rank(priority, n.id);
    if (r >= bestRank) {
      best = n;
      bestRank = r;
    }
  }
  return best;
}

function rank(priority: Array<string | null>, id: string): number {
  const idx = priority.indexOf(id);
  return idx === -1 ? 0 : idx + 1;
}

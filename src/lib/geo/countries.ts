import { feature } from "topojson-client";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import atlas from "world-atlas/countries-50m.json";

type Props = { name?: string; id?: string };
type Ring = Position[];

/** West, south, east, north in longitude / latitude. */
export type LngLatBounds = [number, number, number, number];

export type CountryGeo = {
  collection: FeatureCollection<Geometry, Props>;
  bounds: Map<string, LngLatBounds>;
};

let cache: CountryGeo | null = null;

function featureId(id: unknown, name: string): string {
  if (id == null || id === "") return `x-${name}`;
  return String(id);
}

function crosses(a: Position, b: Position) {
  return Math.abs(a[0] - b[0]) > 180;
}

function cutLatitude(a: Position, b: Position) {
  const toEdge = (lon: number) => (lon >= 0 ? 180 - lon : lon + 180);
  const da = toEdge(a[0]);
  const db = toEdge(b[0]);
  const t = da + db === 0 ? 0 : da / (da + db);
  return a[1] + (b[1] - a[1]) * t;
}

/** Break rings that jump the date line, so the stroke is not drawn across the ocean. */
function splitOuterRing(ring: Ring): Ring[] {
  const closed =
    ring.length > 1 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1];
  const points = (closed ? ring.slice(0, -1) : ring) as Ring;
  let first = -1;
  for (let i = 0; i < points.length; i++) {
    const prev = points[(i + points.length - 1) % points.length];
    if (crosses(prev, points[i])) {
      first = i;
      break;
    }
  }
  if (first < 0) return [ring];

  const parts: Ring[] = [];
  let part: Ring | null = null;
  const count = points.length;
  for (let step = 0; step <= count; step++) {
    const index = (first + step) % count;
    const prev = points[(index + count - 1) % count];
    const curr = points[index];
    if (!crosses(prev, curr)) {
      part?.push([curr[0], curr[1]]);
      continue;
    }
    const latitude = cutLatitude(prev, curr);
    if (part && part.length) {
      part.push([prev[0] >= 0 ? 180 : -180, latitude]);
      part.push([part[0][0], part[0][1]]);
      if (part.length >= 4) parts.push(part);
    }
    if (step === count) break;
    part = [
      [curr[0] >= 0 ? 180 : -180, latitude],
      [curr[0], curr[1]],
    ];
  }
  return parts.length ? parts : [ring];
}

function fixPolygon(rings: Ring[]): Ring[][] {
  if (!rings.length) return [];
  const [outer, ...holes] = rings;
  const pieces = splitOuterRing(outer);
  if (pieces.length <= 1 || holes.length) return [rings];
  return pieces.map((piece) => [piece]);
}

function fixGeometry(geometry: Geometry): Geometry {
  if (geometry.type === "Polygon") {
    const polygons = fixPolygon(geometry.coordinates as Ring[]);
    return polygons.length === 1
      ? { type: "Polygon", coordinates: polygons[0] }
      : { type: "MultiPolygon", coordinates: polygons };
  }
  if (geometry.type === "MultiPolygon") {
    return {
      type: "MultiPolygon",
      coordinates: (geometry.coordinates as Ring[][]).flatMap((polygon) => fixPolygon(polygon)),
    };
  }
  return geometry;
}

function walk(node: unknown, box: { w: number; s: number; e: number; n: number }) {
  if (!Array.isArray(node) || node.length === 0) return;
  if (typeof node[0] === "number") {
    const x = node[0] as number;
    const y = node[1] as number;
    if (x < box.w) box.w = x;
    if (y < box.s) box.s = y;
    if (x > box.e) box.e = x;
    if (y > box.n) box.n = y;
    return;
  }
  for (const child of node) walk(child, box);
}

export function getCountriesGeo(): CountryGeo {
  if (cache) return cache;
  const raw = feature(
    atlas as never,
    (atlas as unknown as { objects: { countries: never } }).objects.countries,
  ) as unknown as FeatureCollection<Geometry, Props>;

  const features: Feature<Geometry, Props>[] = [];
  const bounds = new Map<string, LngLatBounds>();
  for (const item of raw.features) {
    const name = item.properties?.name ?? "Unknown";
    const id = featureId(item.id, name);
    if (id === "010" || name === "Antarctica") continue;
    const geometry = item.geometry ? fixGeometry(item.geometry) : item.geometry;
    features.push({ ...item, id, geometry, properties: { name, id } });
    const box = { w: 180, s: 90, e: -180, n: -90 };
    walk(geometry, box);
    if (box.e >= box.w && box.n >= box.s) bounds.set(id, [box.w, box.s, box.e, box.n]);
  }

  cache = { collection: { type: "FeatureCollection", features }, bounds };
  return cache;
}
